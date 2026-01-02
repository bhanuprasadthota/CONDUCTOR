export {};

declare global {
  interface Window {
    conductor: {
      navigate: (url: string) => Promise<{ success: boolean }>;
      click: (selector: string) => Promise<{ success: boolean }>;
      type: (selector: string, text: string) => Promise<{ success: boolean }>;
      scroll: (direction: "up" | "down") => Promise<{ success: boolean }>;
      screenshot: () => Promise<string>;
      domSummary: () => Promise<
        {
          tag: string;
          text: string;
          id: string;
          name: string;
        }[]
      >;
      onReady: (cb: () => void) => void;
      // inset controls
      setInset: (inset: number) => Promise<{ success: boolean } | { success: false; error: string }>;
      getInset: () => Promise<number>;
      // conductorControl: automation start/stop/getState
      conductorControl?: {
        start: () => Promise<void>;
        stop: () => Promise<void>;
        getState: () => Promise<{ paused?: boolean } | null>;
      };
      // automation runner (embedded/playwright)
      automation?: {
        runScript: (script: any[]) => Promise<void>;
        stopScript: () => Promise<void>;
        runPlaywright: (script: any[]) => Promise<void>;
        stopPlaywright: () => Promise<void>;
      };
      automationStepped?: {
        begin: (script: any[]) => Promise<{ success: boolean }>;
        stepNext: () => Promise<{ success: boolean }>;
        getQueued: () => Promise<{ success: boolean; queued?: any[] }>;
      };
      // automation event listeners
      automationEvents?: {
        onPaused: (cb: (data: any) => void) => () => void;
        onLog: (cb: (data: any) => void) => () => void;
        onFinished: (cb: () => void) => () => void;
      };
      // logs persistence API
      logs?: {
        append: (line: string) => Promise<{ success: boolean; path?: string }>;
        list: () => Promise<{ success: boolean; files?: string[] }>; 
        export: () => Promise<{ success: boolean; path?: string }>;
        clear: () => Promise<{ success: boolean }>;
      };
      // developer tools
      tools?: {
        domCapture: () => Promise<{ success: boolean; htmlPath?: string; imgPath?: string; error?: string }>;
        extractElements: () => Promise<{ success: boolean; elements?: Array<{ tag: string; text: string; selector: string; x: number; y: number; width: number; height: number }>; error?: string }>;
      };
      llm?: {
        plan: (prompt: string) => Promise<{ success: boolean; plan?: any[]; error?: string }>;
      };
      memory?: {
        set: (record: any) => Promise<{ success: boolean; record?: any; error?: string }>;
        get: (id: string) => Promise<{ success: boolean; record?: any; error?: string }>;
        list: () => Promise<{ success: boolean; records?: any[]; error?: string }>;
        delete: (id: string) => Promise<{ success: boolean; error?: string }>;
      };
      // orchestrator control exposed via preload
      orchestratorControl?: {
        resume: (payload?: any) => Promise<{ success: boolean } | { success: false; error: string }>;
        setVisionEnabled: (v: boolean) => Promise<{ success: boolean } | { success: false; error: string }>;
        getVisionEnabled: () => Promise<{ success: boolean; enabled?: boolean } | { success: false; error: string }>;
      };
      // orchestrator event hooks
      orchestrator?: {
        onStepStart: (cb: (data: any) => void) => () => void;
        onStepDone: (cb: (data: any) => void) => () => void;
        onStepError: (cb: (data: any) => void) => () => void;
        onToolResult: (cb: (data: any) => void) => () => void;
        onFinished: (cb: () => void) => () => void;
        onPaused: (cb: (data: any) => void) => () => void;
        onVisionAttempt?: (cb: (data: any) => void) => () => void;
        onVisionResult?: (cb: (data: any) => void) => () => void;
        onVisionEnabled?: (cb: (data: any) => void) => () => void;
      };
    };
  }
}
