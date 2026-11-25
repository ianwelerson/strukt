// The workbench looks up its web workers through this global.
interface Window {
  MonacoEnvironment?: {
    getWorkerUrl?: (moduleId: string, label: string) => string;
    getWorkerOptions?: (moduleId: string, label: string) => WorkerOptions;
  };
}
