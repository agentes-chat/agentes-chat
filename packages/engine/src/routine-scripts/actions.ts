/** A prediction to check against the agent's work. The script never gets the write tool. */
export const TASK_ACTIONS = ["create_issue", "update_issue", "comment_issue"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const isTaskAction = (value: unknown): value is TaskAction => TASK_ACTIONS.some((name) => name === value);
