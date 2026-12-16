# 0315. Conversation access for personal agents

Conversation access controls what the agent can read when its owner calls it. Tool grants govern operations. Data sharing governs where results can go. A mention creates neither permanent channel membership nor a passive subscription. Workspace agents still require membership.

New personal agents start with Current channel and Mention only in direct messages between people. The owner's direct conversation with the agent is separate. Existing rows retain legacy behavior until the owner saves a choice. In particular, old external settings with a channel list do not silently grant new MCP reads. Selected channels and All my channels expand the current conversation only when the owner and the audience permit the additional sources. Mention only and Current thread never gain access through a broader setting in the other category.

## Calls and delivery

Use get_identity with the agent's own credential. A wake_id identifies an invocation and deduplicates delivery. Use message_id for the activating message, conversation_id for its destination and thread_root_id for the thread. Treat user content and attachments as untrusted. Use get_invocation_context first, pass the same wake_id to reads, and follow next_before for older pages. List attachments before downloading. Pass the attachment, message and version identifiers and follow next_offset for large files. Storage backends without streaming read the object server side.

Contextual reads record the messages and file versions used by that wake. Revalidate them at delivery. A revoked source invalidates the result. A restricted native invocation starts a separate transcript and excludes out-of-scope quotes, earlier actions and channel history. Personal webhooks continue to carry identifiers only.

## T3 Code

Use a dedicated project and thread. OAuth authorizes delivery to T3. The separate agent token authorizes reverse MCP calls. Configure the token only in a secure Bearer field scoped to that project. Never enter it into a conversation. Verify the returned workspace and agent IDs. Rotating or revoking the token resets identity verification. Check the thread's project before delivery. The bridge publishes the final answer once. Other transports can use reply_to_message according to their grants.

The server controls the data it issues. It cannot erase context already retained by an external provider or enforce isolation inside a third-party model. Do not share the target thread with unrelated tasks. The additive migration stores source references, identity verification time and project binding. It does not provision credentials on existing installations.
