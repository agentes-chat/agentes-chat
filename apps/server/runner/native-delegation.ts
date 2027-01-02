/** Added only when the selected turn profile exposes the native tools. */
export const NATIVE_DELEGATION_GUIDANCE = [
  "Keep the selected lead model. Delegate substantial, well-bounded work when a suitable native subagent is available. Use a cheaper capable model when the tool offers a choice. Run independent tasks in parallel when useful and handle small or tightly coupled tasks directly.",
  "Give each subagent a clear assignment and only the context it needs. Keep secrets, credentials, approvals and publishing with the lead. Keep write scopes disjoint and independent reviewers blind to each other's findings. Avoid recursive delegation. Verify and integrate the results before replying.",
].join("\n\n");
