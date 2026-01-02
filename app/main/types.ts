export type DecisionInput = {
  goal: string;
  page?: any;
  taskState?: any;
};

export type DecisionOutput = {
  action: 'navigate' | 'click' | 'type' | 'tool' | 'awaitHuman' | string;
  url?: string;
  selector?: string;
  text?: string;
  name?: string; // tool name
  reason?: string;
  confidence?: number;
  terminal?: boolean;
  [k: string]: any;
};

export type TaskState = {
  goal: string;
  phase?: string;
  lastSuccessfulAction?: any;
  lastFailedAction?: any;
  retries?: number;
  visitedUrls?: string[];
  [k: string]: any;
};
