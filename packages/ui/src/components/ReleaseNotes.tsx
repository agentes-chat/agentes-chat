import type { ReactNode } from "react";
import { INLINE, parseMarkdown } from "../markdown";
import "../styles/release-notes.css";

function external(raw: string, label: string, key: number, open?: (url: string) => void) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return label;
  }
  if (url.protocol !== "https:" || url.username || url.password) return label;
  const pull = url.hostname === "github.com" && url.pathname.match(/^\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/);
  return (
    <a
      key={key}
      className="ac-link"
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={
        open
          ? (e) => {
              e.preventDefault();
              open(url.href);
            }
          : undefined
      }
    >
      {pull && label === raw ? `#${pull[1]}` : label}
    </a>
  );
}

/** Release text is public. Keep links external and never resolve references against the signed-in workspace. */
export function ReleaseNotes({ notes, open }: { notes: string; open?: (url: string) => void }) {
  function inline(text: string) {
    const compare = /^\*\*([^*]+)\*\*:\s+(https:\/\/github\.com\/[^/]+\/[^/]+\/compare\/\S+)$/.exec(text);
    if (compare?.[2] && compare[1]) return external(compare[2], compare[1], 0, open);
    const parts: ReactNode[] = [];
    let start = 0;
    for (const match of text.matchAll(new RegExp(INLINE.source, "g"))) {
      parts.push(text.slice(start, match.index));
      const [token, code, bold, em, link, url, , strike] = match;
      const key = match.index;
      if (code) parts.push(<code key={key}>{code.slice(1, -1)}</code>);
      else if (bold) parts.push(<strong key={key}>{bold.slice(2, -2)}</strong>);
      else if (em) parts.push(<em key={key}>{em.slice(1, -1)}</em>);
      else if (strike) parts.push(<del key={key}>{strike.slice(2, -2)}</del>);
      else if (link) {
        const split = link.indexOf("](");
        parts.push(external(link.slice(split + 2, -1), link.slice(1, split), key, open));
      } else if (url) parts.push(external(url, url, key, open));
      else parts.push(token);
      start = key + token.length;
    }
    parts.push(text.slice(start));
    return parts;
  }

  return (
    <div className="ac-release">
      {parseMarkdown(notes, { breaks: true, ranges: true }).map((block) => {
        const key = block.range[0];
        switch (block.type) {
          case "list": {
            const List = block.ordered ? "ol" : "ul";
            return (
              <List key={key} start={block.start}>
                {block.items.map((item, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: Immutable lines can be identical.
                  <li key={key + i}>{inline(item)}</li>
                ))}
              </List>
            );
          }
          case "heading":
            return <h3 key={key}>{inline(block.text)}</h3>;
          case "code":
            return <code key={key}>{block.text}</code>;
          case "quote":
            return <blockquote key={key}>{inline(block.text)}</blockquote>;
          case "paragraph":
            return <p key={key}>{inline(block.text)}</p>;
          case "table":
            return <p key={key}>{inline([block.header, ...block.rows].map((row) => row.join(" · ")).join("\n"))}</p>;
          case "embed":
            return <p key={key}>{block.target}</p>;
          case "details":
            return <p key={key}>{block.summary}</p>;
          default:
            return null;
        }
      })}
    </div>
  );
}
