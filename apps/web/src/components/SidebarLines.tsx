import type { ReactNode } from "react";

/**
 * The detailed list's words (the phone's home): the name, its tag and the time on top; under them `line` alone (the
 * last message, or what an agent is on): the count is on the face. Cut short, the name says itself whole in the row's
 * tip (`data-tip-whole`), as the lines the sidebar puts under it do.
 */
export function ListLines({ name, tag, time, line }: { name: string; tag?: string; time?: string; line: ReactNode }) {
  return (
    <span className="sidebar__lines">
      <span className="sidebar__lines-top ac-captop">
        {tag ? <RowName name={name} tag={tag} /> : <RowLabel>{name}</RowLabel>}
        {time && <span className="sidebar__time">{time}</span>}
      </span>
      {line && <span className="sidebar__lines-sub">{line}</span>}
    </span>
  );
}

/**
 * A name and its tag (an agent's role) on one line, the tag right after the name. Short of room the tag gives way and
 * ends in "…", and the row's tip says it whole (`data-tip-whole`).
 */
export function RowName({ name, tag }: { name: string; tag: string }) {
  return (
    <span className="sidebar__who">
      <RowLabel>{name}</RowLabel>
      <span className="sidebar__kind" data-tip-whole="">
        {tag}
      </span>
    </span>
  );
}

/**
 * A row's name: one line, its end an ellipsis short of room. The row's tip says it whole then, and on the icon rail,
 * where it is only for screen readers (`whole`: what to say instead of its words, "#general" for "general").
 */
export function RowLabel({ children, whole }: { children: ReactNode; whole?: string }) {
  return (
    <span className="sidebar__item-label" data-tip-whole={whole ?? ""}>
      {children}
    </span>
  );
}
