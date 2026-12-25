import { type ArtifactDetail, type LiveKind, useLivePeers } from "@agenteschat/client";
import { namesText } from "@agenteschat/client/lib/format";
import type { Peer } from "@agenteschat/live/awareness";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FacePile, Icon, type IconName, PageChip, useChipGround } from "@/ui";
import { router } from "@/ui/navigation";
import { useLastChange } from "../../drive/file-says";
import { Face } from "../../shared/Face";
import { hereFaces } from "../logic";
import { hereRoute } from "../routes";
import { usePeerLook } from "./peers";
import type { LiveDoc } from "./useLiveDoc";
import { useLiveStatus } from "./useLiveStatus";

/** A face in a chip, and the names it says before "+2". */
const FACE = 22;
const NAMES = 2;

/** What whoever changes a file is said to do, by its kind. */
const DOES = {
  document: "mobile.live.now.document",
  canvas: "mobile.live.now.canvas",
  spreadsheet: "mobile.drive.editing",
  slides: "mobile.drive.editing",
} as const satisfies Record<LiveKind, string>;

const STATUS_ICON = { readOnly: "eye", offline: "wifi", offlineKept: "wifi" } as const satisfies Record<
  string,
  IconName
>;

/**
 * What stands under a live file's title (ADR 0339, ADR 0196 §5): what the person must know of it (read only, no
 * connection), who is changing it now and who else has it open, by face and name, each leading to who is here and where;
 * while nobody changes it, who did last and when. `children`: the page's own one thing to do, first among them.
 */
export function FileChips({
  live,
  kind,
  detail,
  from,
  children,
}: {
  live: LiveDoc;
  kind: LiveKind;
  /** The file as the Drive knows it. */
  detail: ArtifactDetail | undefined;
  /** The Office file it was made from, by name, and how that is said whole ("Imported from Plan.docx by Ada"). */
  from?: { name: string; said: string } | undefined;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const look = usePeerLook();
  const lastChange = useLastChange();
  const status = useLiveStatus(live);
  const others = useLivePeers(live.room).filter((p) => !p.self);
  const groups = [
    { key: "changing", says: DOES[kind], who: others.filter((p) => p.state.mode === "editing") },
    { key: "looking", says: "mobile.live.now.here", who: others.filter((p) => p.state.mode !== "editing") },
  ] as const;
  const [changing] = groups;
  const last = detail && changing.who.length === 0 ? detail : null;
  return (
    <>
      {children}
      {status ? (
        <PageChip
          key="status"
          label={t(`mobile.live.status.${status}`)}
          leading={(color) => <Icon name={STATUS_ICON[status]} size={18} color={color} />}
        />
      ) : null}
      {last ? (
        <PageChip
          key="last"
          label={lastChange(last)}
          leading={<Face who={last.updatedBy} size={FACE} live={false} />}
        />
      ) : null}
      {groups.map(({ key, says, who }) =>
        who.length > 0 ? (
          <PageChip
            key={key}
            label={t(says, {
              count: who.length,
              names: namesText(
                t,
                who.map((p) => look(p.user).name),
                NAMES,
                who.length,
              ),
            })}
            leading={<Faces who={who} />}
            onPress={() => live.room && router.push(hereRoute(live.room.fileId))}
          />
        ) : null,
      )}
      {from ? (
        <PageChip
          key="from"
          label={from.name}
          said={from.said}
          leading={(color) => <Icon name="doc" size={18} color={color} />}
        />
      ) : null}
    </>
  );
}

/** Whose chip it is, one face over the other, an agent at work in its aura. */
function Faces({ who }: { who: readonly Peer[] }) {
  const ground = useChipGround();
  const { shown, more } = hereFaces(who);
  const works = shown.map((p) => p.user.kind === "agent" && p.state.mode === "editing");
  return (
    <FacePile size={FACE} ground={ground} more={more} atWork={works}>
      {shown.map(({ user }, i) => (
        <Face
          key={`${user.kind}:${user.id}`}
          who={{ type: user.kind, id: user.id }}
          size={FACE}
          live={false}
          mode={works[i] ? "run" : "idle"}
        />
      ))}
    </FacePile>
  );
}
