// The calendars on this Mac, read with EventKit (Strukt's ADR 0076, D36.14). Read only: it never
// writes an event. Loaded by the app's main process, which holds Strukt's bundle identity, so the
// Calendar permission prompt names Strukt. N-API keeps it loadable in Electron and Node alike.
//
//   authorization()            "authorized" | "denied" | "restricted" | "not_determined" | "write_only"
//   requestAccess()            Promise<boolean>: asks once, the way macOS asks
//   calendars()                [{ id, title, source, color }]
//   events(fromMs, toMs, ids)  [{ id, occurrenceStart, calendarId, start, end, allDay, title,
//                                 location, notes, url, status, organizerIsMe, availability,
//                                 cancelled, repeats, attendeeCount }]
#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <node_api.h>

#define CHECK(call)                                                                                \
  do {                                                                                             \
    if ((call) != napi_ok) {                                                                       \
      napi_throw_error(env, NULL, "EventKit call failed: " #call);                                 \
      return NULL;                                                                                 \
    }                                                                                              \
  } while (0)

static EKEventStore *store(void) {
  static EKEventStore *s = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    s = [[EKEventStore alloc] init];
  });
  return s;
}

static napi_value str(napi_env env, NSString *s) {
  napi_value v;
  const char *c = s ? [s UTF8String] : "";
  napi_create_string_utf8(env, c ? c : "", NAPI_AUTO_LENGTH, &v);
  return v;
}

static void set_str(napi_env env, napi_value obj, const char *key, NSString *value, NSUInteger max) {
  if (!value || value.length == 0) return;
  NSString *cut = value.length > max ? [value substringToIndex:max] : value;
  napi_set_named_property(env, obj, key, str(env, cut));
}

static void set_num(napi_env env, napi_value obj, const char *key, double value) {
  napi_value v;
  napi_create_double(env, value, &v);
  napi_set_named_property(env, obj, key, v);
}

static void set_bool(napi_env env, napi_value obj, const char *key, bool value) {
  napi_value v;
  napi_get_boolean(env, value, &v);
  napi_set_named_property(env, obj, key, v);
}

static const char *status_name(EKAuthorizationStatus s) {
  switch (s) {
  case EKAuthorizationStatusNotDetermined:
    return "not_determined";
  case EKAuthorizationStatusRestricted:
    return "restricted";
  case EKAuthorizationStatusDenied:
    return "denied";
  default:
    break;
  }
  if (@available(macOS 14.0, *)) {
    if (s == EKAuthorizationStatusFullAccess) return "authorized";
    if (s == EKAuthorizationStatusWriteOnly) return "write_only";
  }
  return "authorized";
}

static napi_value Authorization(napi_env env, napi_callback_info info) {
  (void)info;
  EKAuthorizationStatus s = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  napi_value out;
  CHECK(napi_create_string_utf8(env, status_name(s), NAPI_AUTO_LENGTH, &out));
  return out;
}

typedef struct {
  napi_deferred deferred;
  napi_threadsafe_function tsfn;
  bool granted;
} AccessRequest;

static void resolve_access(napi_env env, napi_value js_cb, void *context, void *data) {
  (void)js_cb;
  (void)context;
  AccessRequest *req = (AccessRequest *)data;
  if (env) {
    napi_value v;
    napi_get_boolean(env, req->granted, &v);
    napi_resolve_deferred(env, req->deferred, v);
  }
  napi_release_threadsafe_function(req->tsfn, napi_tsfn_release);
  free(req);
}

static napi_value RequestAccess(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value promise;
  AccessRequest *req = calloc(1, sizeof(AccessRequest));
  if (!req) {
    napi_throw_error(env, NULL, "Out of memory");
    return NULL;
  }
  CHECK(napi_create_promise(env, &req->deferred, &promise));
  napi_value name;
  CHECK(napi_create_string_utf8(env, "strukt-calendar-access", NAPI_AUTO_LENGTH, &name));
  CHECK(napi_create_threadsafe_function(env, NULL, NULL, name, 0, 1, NULL, NULL, NULL, resolve_access, &req->tsfn));
  void (^done)(BOOL, NSError *) = ^(BOOL granted, NSError *error) {
    (void)error;
    req->granted = granted;
    napi_call_threadsafe_function(req->tsfn, req, napi_tsfn_nonblocking);
  };
  if (@available(macOS 14.0, *)) {
    [store() requestFullAccessToEventsWithCompletion:done];
  } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [store() requestAccessToEntityType:EKEntityTypeEvent completion:done];
#pragma clang diagnostic pop
  }
  return promise;
}

static NSString *hex_color(CGColorRef c) {
  if (!c) return nil;
  size_t n = CGColorGetNumberOfComponents(c);
  const CGFloat *v = CGColorGetComponents(c);
  if (n < 3 || !v) return nil;
  return [NSString stringWithFormat:@"#%02x%02x%02x", (int)(v[0] * 255), (int)(v[1] * 255), (int)(v[2] * 255)];
}

static napi_value Calendars(napi_env env, napi_callback_info info) {
  (void)info;
  NSArray<EKCalendar *> *list = [store() calendarsForEntityType:EKEntityTypeEvent];
  napi_value out;
  CHECK(napi_create_array_with_length(env, list.count, &out));
  uint32_t i = 0;
  for (EKCalendar *cal in list) {
    napi_value o;
    napi_create_object(env, &o);
    set_str(env, o, "id", cal.calendarIdentifier, 200);
    set_str(env, o, "title", cal.title, 200);
    set_str(env, o, "source", cal.source.title, 200);
    set_str(env, o, "color", hex_color(cal.CGColor), 16);
    napi_set_element(env, out, i++, o);
  }
  return out;
}

static const char *participant_status(EKParticipantStatus s) {
  switch (s) {
  case EKParticipantStatusAccepted:
    return "accepted";
  case EKParticipantStatusTentative:
    return "tentative";
  case EKParticipantStatusDeclined:
    return "declined";
  case EKParticipantStatusPending:
    return "pending";
  default:
    return "unknown";
  }
}

static const char *availability_name(EKEventAvailability a) {
  switch (a) {
  case EKEventAvailabilityFree:
    return "free";
  case EKEventAvailabilityTentative:
    return "tentative";
  case EKEventAvailabilityUnavailable:
    return "unavailable";
  case EKEventAvailabilityNotSupported:
    return "not_supported";
  default:
    return "busy";
  }
}

/** events(fromMs, toMs, calendarIds?) */
static napi_value Events(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  double fromMs = 0, toMs = 0;
  if (argc < 2 || napi_get_value_double(env, argv[0], &fromMs) != napi_ok ||
      napi_get_value_double(env, argv[1], &toMs) != napi_ok || toMs <= fromMs) {
    napi_throw_type_error(env, NULL, "events(fromMs, toMs, calendarIds?) needs a range");
    return NULL;
  }
  // A week and a day at most: Today never asks for more.
  if (toMs - fromMs > 9.0 * 86400000.0) toMs = fromMs + 9.0 * 86400000.0;
  NSMutableArray<EKCalendar *> *cals = nil;
  bool isArray = false;
  if (argc >= 3) napi_is_array(env, argv[2], &isArray);
  if (isArray) {
    uint32_t n = 0;
    napi_get_array_length(env, argv[2], &n);
    if (n > 0) {
      NSMutableSet<NSString *> *wanted = [NSMutableSet set];
      for (uint32_t i = 0; i < n && i < 200; i++) {
        napi_value el;
        char buf[256];
        size_t len = 0;
        napi_get_element(env, argv[2], i, &el);
        if (napi_get_value_string_utf8(env, el, buf, sizeof buf, &len) == napi_ok)
          [wanted addObject:[NSString stringWithUTF8String:buf]];
      }
      cals = [NSMutableArray array];
      for (EKCalendar *c in [store() calendarsForEntityType:EKEntityTypeEvent])
        if ([wanted containsObject:c.calendarIdentifier]) [cals addObject:c];
    }
  }
  NSDate *from = [NSDate dateWithTimeIntervalSince1970:fromMs / 1000.0];
  NSDate *to = [NSDate dateWithTimeIntervalSince1970:toMs / 1000.0];
  NSPredicate *p = [store() predicateForEventsWithStartDate:from endDate:to calendars:cals];
  NSArray<EKEvent *> *found = [store() eventsMatchingPredicate:p];
  NSUInteger count = MIN(found.count, (NSUInteger)2000);
  napi_value out;
  CHECK(napi_create_array_with_length(env, count, &out));
  for (NSUInteger i = 0; i < count; i++) {
    EKEvent *e = found[i];
    napi_value o;
    napi_create_object(env, &o);
    NSString *ident = e.calendarItemExternalIdentifier ?: e.eventIdentifier;
    set_str(env, o, "id", ident ?: [NSString stringWithFormat:@"evt-%lu", (unsigned long)i], 600);
    set_num(env, o, "occurrenceStart", e.occurrenceDate ? e.occurrenceDate.timeIntervalSince1970 * 1000.0 : e.startDate.timeIntervalSince1970 * 1000.0);
    set_str(env, o, "calendarId", e.calendar.calendarIdentifier, 200);
    set_num(env, o, "start", e.startDate.timeIntervalSince1970 * 1000.0);
    set_num(env, o, "end", e.endDate.timeIntervalSince1970 * 1000.0);
    set_bool(env, o, "allDay", e.allDay);
    set_str(env, o, "title", e.title, 500);
    set_str(env, o, "location", e.location, 2000);
    set_str(env, o, "notes", e.notes, 8000);
    set_str(env, o, "url", e.URL.absoluteString, 2000);
    NSString *me = nil;
    bool organizer = false;
    NSUInteger attendees = 0;
    if (e.hasAttendees) {
      attendees = e.attendees.count;
      for (EKParticipant *a in e.attendees) {
        if (a.isCurrentUser) {
          me = [NSString stringWithUTF8String:participant_status(a.participantStatus)];
          break;
        }
      }
    }
    if (e.organizer && e.organizer.isCurrentUser) organizer = true;
    // Attendee addresses are never read out, only how many there are.
    set_str(env, o, "status", me ?: @"accepted", 16);
    set_bool(env, o, "organizerIsMe", organizer);
    napi_value av;
    napi_create_string_utf8(env, availability_name(e.availability), NAPI_AUTO_LENGTH, &av);
    napi_set_named_property(env, o, "availability", av);
    set_bool(env, o, "cancelled", e.status == EKEventStatusCanceled);
    set_bool(env, o, "repeats", e.hasRecurrenceRules);
    set_num(env, o, "attendeeCount", (double)attendees);
    napi_set_element(env, out, (uint32_t)i, o);
  }
  return out;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"authorization", NULL, Authorization, NULL, NULL, NULL, napi_default, NULL},
      {"requestAccess", NULL, RequestAccess, NULL, NULL, NULL, napi_default, NULL},
      {"calendars", NULL, Calendars, NULL, NULL, NULL, napi_default, NULL},
      {"events", NULL, Events, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof props / sizeof props[0], props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
