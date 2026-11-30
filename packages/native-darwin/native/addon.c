// Strukt's macOS addon: APFS clones, memory readings, process trees, pressure events and power
// assertions. Node-API only, so one build works in Node and in Electron (the daemon runs with
// ELECTRON_RUN_AS_NODE).
#define NAPI_VERSION 8
#include <node_api.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/clonefile.h>
#include <sys/attr.h>
#include <sys/stat.h>
#include <fts.h>
#include <sys/proc_info.h>
#include <sys/sysctl.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <libproc.h>
#include <dispatch/dispatch.h>
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/pwr_mgt/IOPMLib.h>

#define CHECK(call)                                                        \
  do {                                                                     \
    if ((call) != napi_ok) {                                               \
      napi_throw_error(env, NULL, "Strukt native call failed: " #call);   \
      return NULL;                                                         \
    }                                                                      \
  } while (0)

static napi_value throw_errno(napi_env env, const char *what) {
  char msg[256];
  snprintf(msg, sizeof msg, "%s: %s", what, strerror(errno));
  napi_value code, message, error;
  napi_create_string_utf8(env, "ERR_NATIVE", NAPI_AUTO_LENGTH, &code);
  napi_create_string_utf8(env, msg, NAPI_AUTO_LENGTH, &message);
  napi_create_error(env, code, message, &error);
  napi_value errnoValue;
  napi_create_int32(env, errno, &errnoValue);
  napi_set_named_property(env, error, "errno", errnoValue);
  napi_throw(env, error);
  return NULL;
}

static int get_string(napi_env env, napi_value value, char *buf, size_t size) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, value, buf, size, &len) != napi_ok) return 0;
  return len < size - 1;
}

// clonefile(src, dst): copy-on-write clone of a file or a whole directory tree. Never follows a
// symlink at src. Fails if dst exists.
static napi_value Clone(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  if (argc < 2) {
    napi_throw_type_error(env, NULL, "clonefile(src, dst) needs two paths");
    return NULL;
  }
  char src[4096], dst[4096];
  if (!get_string(env, argv[0], src, sizeof src) || !get_string(env, argv[1], dst, sizeof dst)) {
    napi_throw_type_error(env, NULL, "clonefile paths must be strings shorter than 4096 bytes");
    return NULL;
  }
  if (clonefile(src, dst, CLONE_NOFOLLOW) != 0) return throw_errno(env, "clonefile");
  return NULL;
}

static void set_double(napi_env env, napi_value obj, const char *key, double v) {
  napi_value n;
  napi_create_double(env, v, &n);
  napi_set_named_property(env, obj, key, n);
}

// memory(): bytes total/free/active/inactive/wired/compressed, swap used/total, and the kernel's
// pressure level (1 normal, 2 warning, 4 critical).
static napi_value Memory(napi_env env, napi_callback_info info) {
  (void)info;
  uint64_t total = 0;
  size_t len = sizeof total;
  if (sysctlbyname("hw.memsize", &total, &len, NULL, 0) != 0) return throw_errno(env, "hw.memsize");

  vm_statistics64_data_t vm;
  mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
  if (host_statistics64(mach_host_self(), HOST_VM_INFO64, (host_info64_t)&vm, &count) != KERN_SUCCESS) {
    napi_throw_error(env, NULL, "host_statistics64 failed");
    return NULL;
  }
  vm_size_t page = 0;
  host_page_size(mach_host_self(), &page);

  struct xsw_usage swap = {0};
  len = sizeof swap;
  sysctlbyname("vm.swapusage", &swap, &len, NULL, 0);

  int pressure = 0;
  len = sizeof pressure;
  sysctlbyname("kern.memorystatus_vm_pressure_level", &pressure, &len, NULL, 0);

  // The kernel's own share of memory available (0 to 100), what macOS decides pressure on: it
  // counts compressed memory and file cache it can reclaim. -1 when it can't be read.
  int level = -1;
  len = sizeof level;
  if (sysctlbyname("kern.memorystatus_level", &level, &len, NULL, 0) != 0) level = -1;

  napi_value out;
  CHECK(napi_create_object(env, &out));
  set_double(env, out, "total", (double)total);
  set_double(env, out, "free", (double)vm.free_count * page);
  set_double(env, out, "active", (double)vm.active_count * page);
  set_double(env, out, "inactive", (double)vm.inactive_count * page);
  set_double(env, out, "speculative", (double)vm.speculative_count * page);
  set_double(env, out, "wired", (double)vm.wire_count * page);
  set_double(env, out, "compressed", (double)vm.compressor_page_count * page);
  set_double(env, out, "purgeable", (double)vm.purgeable_count * page);
  set_double(env, out, "swapUsed", (double)swap.xsu_used);
  set_double(env, out, "swapTotal", (double)swap.xsu_total);
  set_double(env, out, "pressure", (double)pressure);
  set_double(env, out, "available", (double)level);
  return out;
}

// footprint(pid): the process's physical footprint in bytes (what Activity Monitor calls Memory).
static napi_value Footprint(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  int32_t pid = 0;
  if (argc < 1 || napi_get_value_int32(env, argv[0], &pid) != napi_ok || pid <= 0) {
    napi_throw_type_error(env, NULL, "footprint(pid) needs a positive pid");
    return NULL;
  }
  struct rusage_info_v4 ri;
  if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) != 0) return throw_errno(env, "proc_pid_rusage");
  napi_value out;
  CHECK(napi_create_double(env, (double)ri.ri_phys_footprint, &out));
  return out;
}

static double ticks_to_ns(uint64_t ticks) {
  static mach_timebase_info_data_t base = {0, 0};
  if (base.denom == 0) mach_timebase_info(&base);
  return (double)ticks * base.numer / base.denom;
}

static int get_pid_arg(napi_env env, napi_callback_info info, const char *usage, int32_t *pid) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return 0;
  if (argc < 1 || napi_get_value_int32(env, argv[0], pid) != napi_ok || *pid <= 0) {
    napi_throw_type_error(env, NULL, usage);
    return 0;
  }
  return 1;
}

// processes(): every process of the current user with its parent, group, start time, state,
// name, footprint and CPU time. Other users' processes are left out.
static napi_value Processes(napi_env env, napi_callback_info info) {
  (void)info;
  int bytes = proc_listallpids(NULL, 0);
  if (bytes <= 0) return throw_errno(env, "proc_listallpids");
  size_t cap = (size_t)bytes + 256;
  pid_t *pids = calloc(cap, sizeof(pid_t));
  if (!pids) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  int count = proc_listallpids(pids, (int)(cap * sizeof(pid_t)));
  if (count < 0) {
    free(pids);
    return throw_errno(env, "proc_listallpids");
  }
  if ((size_t)count > cap) count = (int)cap;
  uid_t me = getuid();
  napi_value out;
  if (napi_create_array(env, &out) != napi_ok) {
    free(pids);
    return NULL;
  }
  uint32_t n = 0;
  for (int i = 0; i < count; i++) {
    pid_t pid = pids[i];
    if (pid <= 0) continue;
    struct proc_bsdinfo bsd;
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bsd, sizeof bsd) != (int)sizeof bsd) continue;
    if (bsd.pbi_uid != me) continue;
    napi_value p;
    if (napi_create_object(env, &p) != napi_ok) break;
    set_double(env, p, "pid", (double)pid);
    set_double(env, p, "ppid", (double)bsd.pbi_ppid);
    set_double(env, p, "pgid", (double)bsd.pbi_pgid);
    // With the pid, the start time tells a process from a later one that reused its pid.
    set_double(env, p, "startMs",
               (double)bsd.pbi_start_tvsec * 1000.0 + (double)bsd.pbi_start_tvusec / 1000.0);
    napi_value stopped;
    napi_get_boolean(env, bsd.pbi_status == SSTOP, &stopped);
    napi_set_named_property(env, p, "stopped", stopped);
    const char *name = bsd.pbi_name[0] ? bsd.pbi_name : bsd.pbi_comm;
    napi_value nameValue;
    napi_create_string_utf8(env, name, strnlen(name, sizeof bsd.pbi_name), &nameValue);
    napi_set_named_property(env, p, "name", nameValue);
    struct rusage_info_v4 ri;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&ri) == 0) {
      set_double(env, p, "footprint", (double)ri.ri_phys_footprint);
      set_double(env, p, "cpuNs", ticks_to_ns(ri.ri_user_time + ri.ri_system_time));
    } else {
      set_double(env, p, "footprint", 0);
      set_double(env, p, "cpuNs", 0);
    }
    napi_set_element(env, out, n++, p);
  }
  free(pids);
  return out;
}

// childPids(pid): the direct children of a process.
static napi_value ChildPids(napi_env env, napi_callback_info info) {
  int32_t pid = 0;
  if (!get_pid_arg(env, info, "childPids(pid) needs a positive pid", &pid)) return NULL;
  enum { MAX_KIDS = 4096 };
  pid_t *kids = calloc(MAX_KIDS, sizeof(pid_t));
  if (!kids) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  int count = proc_listchildpids(pid, kids, (int)(MAX_KIDS * sizeof(pid_t)));
  if (count < 0) {
    free(kids);
    return throw_errno(env, "proc_listchildpids");
  }
  if (count > MAX_KIDS) count = MAX_KIDS;
  napi_value out;
  if (napi_create_array(env, &out) != napi_ok) {
    free(kids);
    return NULL;
  }
  uint32_t n = 0;
  for (int i = 0; i < count; i++) {
    if (kids[i] <= 0) continue;
    napi_value v;
    napi_create_int32(env, kids[i], &v);
    napi_set_element(env, out, n++, v);
  }
  free(kids);
  return out;
}

// processInfo(pid): the command line and only the STRUKT_* environment variables of one of your
// processes, from KERN_PROCARGS2. Nothing else from its environment leaves this function, so
// secrets in other variables never reach JavaScript. Null when the process is gone or not yours.
static napi_value ProcessInfo(napi_env env, napi_callback_info info) {
  int32_t pid = 0;
  if (!get_pid_arg(env, info, "processInfo(pid) needs a positive pid", &pid)) return NULL;
  int argmax = 0;
  size_t len = sizeof argmax;
  int maxmib[2] = {CTL_KERN, KERN_ARGMAX};
  if (sysctl(maxmib, 2, &argmax, &len, NULL, 0) != 0 || argmax <= 0) return throw_errno(env, "kern.argmax");
  char *buf = malloc((size_t)argmax);
  if (!buf) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  int mib[3] = {CTL_KERN, KERN_PROCARGS2, pid};
  size_t size = (size_t)argmax;
  napi_value result;
  if (sysctl(mib, 3, buf, &size, NULL, 0) != 0 || size < sizeof(int)) {
    free(buf);
    napi_get_null(env, &result);
    return result;
  }
  int argc = 0;
  memcpy(&argc, buf, sizeof argc);
  char *p = buf + sizeof argc;
  char *end = buf + size;
  // Skip the executable path and the padding after it.
  while (p < end && *p) p++;
  while (p < end && !*p) p++;
  napi_value args, vars;
  napi_create_array(env, &args);
  napi_create_object(env, &vars);
  uint32_t a = 0;
  for (int i = 0; i < argc && p < end; i++) {
    size_t l = strnlen(p, (size_t)(end - p));
    napi_value s;
    napi_create_string_utf8(env, p, l > 1024 ? 1024 : l, &s);
    napi_set_element(env, args, a++, s);
    p += l + 1;
  }
  while (p < end && *p) {
    size_t l = strnlen(p, (size_t)(end - p));
    if (l > 7 && strncmp(p, "STRUKT_", 7) == 0) {
      char *eq = memchr(p, '=', l);
      size_t kl = eq ? (size_t)(eq - p) : 0;
      char key[128];
      if (eq && kl < sizeof key) {
        memcpy(key, p, kl);
        key[kl] = 0;
        size_t vl = l - kl - 1;
        napi_value v;
        napi_create_string_utf8(env, eq + 1, vl > 256 ? 256 : vl, &v);
        napi_set_named_property(env, vars, key, v);
      }
    }
    p += l + 1;
  }
  free(buf);
  napi_create_object(env, &result);
  napi_set_named_property(env, result, "args", args);
  napi_set_named_property(env, result, "env", vars);
  return result;
}

// Pressure events: a dispatch source that calls JavaScript with 1 (normal), 2 (warning) or
// 4 (critical) when the kernel's memory pressure changes.
typedef struct {
  dispatch_source_t source;
  napi_threadsafe_function fn;
  int closed;
} PressureWatch;

static void pressure_call_js(napi_env env, napi_value js_cb, void *context, void *data) {
  (void)context;
  if (!env || !js_cb) return;
  napi_value undefined, arg;
  napi_get_undefined(env, &undefined);
  napi_create_int32(env, (int32_t)(intptr_t)data, &arg);
  napi_call_function(env, undefined, js_cb, 1, &arg, NULL);
}

static void pressure_event(void *ctx) {
  PressureWatch *w = ctx;
  unsigned long flags = dispatch_source_get_data(w->source);
  intptr_t level = (flags & DISPATCH_MEMORYPRESSURE_CRITICAL) ? 4 : (flags & DISPATCH_MEMORYPRESSURE_WARN) ? 2 : 1;
  napi_call_threadsafe_function(w->fn, (void *)level, napi_tsfn_nonblocking);
}

static void pressure_cancel(void *ctx) {
  PressureWatch *w = ctx;
  napi_release_threadsafe_function(w->fn, napi_tsfn_release);
  dispatch_release(w->source);
  free(w);
}

static napi_value PressureClose(napi_env env, napi_callback_info info) {
  void *data = NULL;
  CHECK(napi_get_cb_info(env, info, NULL, NULL, NULL, &data));
  PressureWatch *w = data;
  if (w && !w->closed) {
    w->closed = 1;
    dispatch_source_cancel(w->source);
  }
  return NULL;
}

// watchPressure(callback): returns { close() }. It never keeps the process alive by itself.
static napi_value WatchPressure(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  napi_valuetype type;
  if (argc < 1 || napi_typeof(env, argv[0], &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, NULL, "watchPressure(callback) needs a function");
    return NULL;
  }
  PressureWatch *w = calloc(1, sizeof *w);
  if (!w) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  napi_value name;
  napi_create_string_utf8(env, "strukt-pressure", NAPI_AUTO_LENGTH, &name);
  if (napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, NULL, NULL, NULL, pressure_call_js,
                                      &w->fn) != napi_ok) {
    free(w);
    napi_throw_error(env, NULL, "could not create the pressure callback");
    return NULL;
  }
  napi_unref_threadsafe_function(env, w->fn);
  w->source = dispatch_source_create(
      DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
      DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL,
      dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
  if (!w->source) {
    napi_release_threadsafe_function(w->fn, napi_tsfn_release);
    free(w);
    napi_throw_error(env, NULL, "could not watch memory pressure");
    return NULL;
  }
  dispatch_set_context(w->source, w);
  dispatch_source_set_event_handler_f(w->source, pressure_event);
  dispatch_source_set_cancel_handler_f(w->source, pressure_cancel);
  dispatch_resume(w->source);
  napi_value handle, closeFn;
  CHECK(napi_create_object(env, &handle));
  CHECK(napi_create_function(env, "close", NAPI_AUTO_LENGTH, PressureClose, w, &closeFn));
  CHECK(napi_set_named_property(env, handle, "close", closeFn));
  return handle;
}

// keepAwake(reason): holds a power assertion so the Mac doesn't idle-sleep. Returns its id.
static napi_value KeepAwake(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  char reason[256];
  if (argc < 1 || !get_string(env, argv[0], reason, sizeof reason) || !reason[0]) {
    napi_throw_type_error(env, NULL, "keepAwake(reason) needs a short reason");
    return NULL;
  }
  CFStringRef text = CFStringCreateWithCString(kCFAllocatorDefault, reason, kCFStringEncodingUTF8);
  if (!text) {
    napi_throw_error(env, NULL, "keepAwake: bad reason text");
    return NULL;
  }
  IOPMAssertionID id = kIOPMNullAssertionID;
  IOReturn r =
      IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleSystemSleep, kIOPMAssertionLevelOn, text, &id);
  CFRelease(text);
  if (r != kIOReturnSuccess) {
    napi_throw_error(env, "ERR_NATIVE", "IOPMAssertionCreateWithName failed");
    return NULL;
  }
  napi_value out;
  CHECK(napi_create_uint32(env, id, &out));
  return out;
}

// releaseAwake(id): lets the Mac sleep again. False when the assertion was already gone.
static napi_value ReleaseAwake(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  uint32_t id = 0;
  if (argc < 1 || napi_get_value_uint32(env, argv[0], &id) != napi_ok || id == 0) {
    napi_throw_type_error(env, NULL, "releaseAwake(id) needs an assertion id");
    return NULL;
  }
  napi_value out;
  CHECK(napi_get_boolean(env, IOPMAssertionRelease(id) == kIOReturnSuccess, &out));
  return out;
}

// diskUsage(path): walks a folder off the main thread and resolves with its files, logical
// size, allocated bytes and private bytes. Private bytes are blocks no APFS clone shares
// (ATTR_CMNEXT_PRIVATESIZE); allocated minus private is what clones share. Symlinks are not
// followed and other volumes are skipped.
typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  char path[4096];
  double files, logical, allocated, priv;
  int privateKnown;
  int error;
} DiskJob;

typedef struct {
  u_int32_t length;
  attribute_set_t returned;
  off_t privateSize;
} __attribute__((aligned(4), packed)) PrivateAttr;

static int private_size(const char *path, off_t *out) {
  struct attrlist list;
  memset(&list, 0, sizeof list);
  list.bitmapcount = ATTR_BIT_MAP_COUNT;
  list.commonattr = ATTR_CMN_RETURNED_ATTRS;
  list.forkattr = ATTR_CMNEXT_PRIVATESIZE;
  PrivateAttr buf;
  if (getattrlist(path, &list, &buf, sizeof buf, FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED) != 0) return 0;
  if (!(buf.returned.forkattr & ATTR_CMNEXT_PRIVATESIZE)) return 0;
  *out = buf.privateSize;
  return 1;
}

static void DiskExecute(napi_env env, void *data) {
  (void)env;
  DiskJob *job = data;
  char *roots[] = {job->path, NULL};
  FTS *fts = fts_open(roots, FTS_PHYSICAL | FTS_XDEV | FTS_NOCHDIR, NULL);
  if (!fts) {
    job->error = errno;
    return;
  }
  job->privateKnown = 1;
  FTSENT *e;
  while ((e = fts_read(fts)) != NULL) {
    if (e->fts_info != FTS_F || !e->fts_statp) continue;
    job->files += 1;
    job->logical += (double)e->fts_statp->st_size;
    double allocated = (double)e->fts_statp->st_blocks * 512.0;
    job->allocated += allocated;
    off_t p = 0;
    if (private_size(e->fts_path, &p)) job->priv += (double)p;
    else {
      job->priv += allocated;
      job->privateKnown = 0;
    }
  }
  fts_close(fts);
}

static void DiskComplete(napi_env env, napi_status status, void *data) {
  DiskJob *job = data;
  if (status != napi_ok || job->error) {
    napi_value code, message, error;
    char msg[256];
    snprintf(msg, sizeof msg, "diskUsage: %s", strerror(job->error ? job->error : EIO));
    napi_create_string_utf8(env, "ERR_NATIVE", NAPI_AUTO_LENGTH, &code);
    napi_create_string_utf8(env, msg, NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, code, message, &error);
    napi_reject_deferred(env, job->deferred, error);
  } else {
    napi_value out;
    napi_create_object(env, &out);
    set_double(env, out, "files", job->files);
    set_double(env, out, "logical", job->logical);
    set_double(env, out, "allocated", job->allocated);
    set_double(env, out, "private", job->priv);
    napi_value known;
    napi_get_boolean(env, job->privateKnown, &known);
    napi_set_named_property(env, out, "privateKnown", known);
    napi_resolve_deferred(env, job->deferred, out);
  }
  napi_delete_async_work(env, job->work);
  free(job);
}

static napi_value DiskUsage(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  DiskJob *job = calloc(1, sizeof *job);
  if (!job) {
    napi_throw_error(env, NULL, "diskUsage: out of memory");
    return NULL;
  }
  if (argc < 1 || !get_string(env, argv[0], job->path, sizeof job->path)) {
    free(job);
    napi_throw_type_error(env, NULL, "diskUsage(path) needs a path shorter than 4096 bytes");
    return NULL;
  }
  napi_value promise, name;
  CHECK(napi_create_promise(env, &job->deferred, &promise));
  CHECK(napi_create_string_utf8(env, "strukt.diskUsage", NAPI_AUTO_LENGTH, &name));
  CHECK(napi_create_async_work(env, NULL, name, DiskExecute, DiskComplete, job, &job->work));
  CHECK(napi_queue_async_work(env, job->work));
  return promise;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"clonefile", NULL, Clone, NULL, NULL, NULL, napi_enumerable, NULL},
      {"memory", NULL, Memory, NULL, NULL, NULL, napi_enumerable, NULL},
      {"footprint", NULL, Footprint, NULL, NULL, NULL, napi_enumerable, NULL},
      {"processes", NULL, Processes, NULL, NULL, NULL, napi_enumerable, NULL},
      {"childPids", NULL, ChildPids, NULL, NULL, NULL, napi_enumerable, NULL},
      {"processInfo", NULL, ProcessInfo, NULL, NULL, NULL, napi_enumerable, NULL},
      {"watchPressure", NULL, WatchPressure, NULL, NULL, NULL, napi_enumerable, NULL},
      {"keepAwake", NULL, KeepAwake, NULL, NULL, NULL, napi_enumerable, NULL},
      {"releaseAwake", NULL, ReleaseAwake, NULL, NULL, NULL, napi_enumerable, NULL},
      {"diskUsage", NULL, DiskUsage, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  CHECK(napi_define_properties(env, exports, sizeof props / sizeof props[0], props));
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
