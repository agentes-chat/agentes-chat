# 0329. How busy the computer is, in the sidebar

- Status: Proposed
- Date: 2026-12-22
- Extends: ADR 0025 (connected computers), 0128 (the task manager, which says there is no per-task CPU), 0161 (standby)
- Code: adapters `host-stats.ts` (`UsageReader`), `machine-protocol.ts` (`computer.usage`, `COMPUTER_USAGE_PROTOCOL`);
  runner `handlers.ts`; engine `machine-usage.ts` (`computerUsage`, `saysUsage`); server `routes/machines.ts`
  (`GET …/machines/{machineId}/usage`); client `useComputerUsage`; web `components/SidebarUsage.tsx`

## Context

Several agents on one computer can fill it, and nothing in the apps said so: a computer reports its load as a day's
average, sampled every few minutes, for the usage report. People kept a system monitor open to tell a slow app from a
full computer.

## Decision

1. **The runner answers, as someone looks.** `computer.usage` (protocol 124) returns the share of the whole computer's
   processors and memory in use by everything on it, and its memory in bytes. The processors' share is what they did
   since the last answer (a half-second sample when that is over 30 s old). Nothing is stored or pushed.
2. **Not the desktop app's bridge.** The site is told almost nothing of the computer it is drawn on (ADR 0036), and the
   app may show any server's site. Through the runner the numbers follow the computer's own permissions, and the web
   shows them too.
3. **Who reads it**: admins and whoever connected the computer, as its disk. Never the workspace's own computer, which
   asking would keep awake (ADR 0161). An older runner is never asked (`saysUsage` false on the list).
4. **Which computer**: the one the desktop app runs on, else the only one online the person may read, else none.
5. **It must cost nothing to look at.** Asked every 5 s and only while someone is there (`sight` `present`), drawn apart
   from the sidebar, with no moving bars: in the Linux app each frame is a repaint on the CPU.

## Consequences

- It is the whole computer's use, not the agents' share nor each agent's: that needs the agents' process trees, on three
  systems, and is left for later.
- The phone doesn't show it: it has no sidebar, and its computer screen can read the same route later.
