# Requester guidance during an agent consultation

An agent pair reuses one private conversation across requests. The web app and installed PWA show a filtered exchange. A requester can guide either active participant there without joining the pair's private conversation. Other readers keep their existing view. The native mobile client retains its read-only panel until it adopts the new endpoint.

The server checks the original requester recorded on the consultation, current channel posting rights, the agent audience and the person behind the run. A send names one agent and one run. The server checks both against the open exchange inside the transaction that saves the message and queues it. Closing the exchange or changing the run makes a stale send fail.

The message is attributed to the human and bound to the exchange. It skips ordinary mention dispatch. The selected run receives it through its inbox and can read it live where supported. A pending decision still requires the existing approval or answer flow. A completed run cannot spawn a replacement from leftover guidance. The asking agent receives recent guidance to its colleague as quoted context with the report. This context grants no permission.
