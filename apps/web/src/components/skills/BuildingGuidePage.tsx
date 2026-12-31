import { useBuildingGuide } from "@agenteschat/client";
import { skillBodyToRead } from "@agenteschat/client/lib/skills";
import { Button, Disclosure, EmptyState, Icon, PageHeader } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { Markdown } from "@/lib/markdown";
import { usePageTitle } from "@/lib/page-title";
import { SideList, SideRow } from "./SkillAside";
import "./skills.css";

/**
 * The Building guide's page (ADR 0409): the skill that comes with the server and teaches agents to write Workspace apps,
 * as a skill's page with nothing to change on it. What it teaches, the agents it loads for, and each of its topics,
 * opened in place.
 */
export function BuildingGuidePage() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const guide = useBuildingGuide(org.id);
  const title = t("skills.guide.title");
  usePageTitle([title, t("skills.title")]);
  const nameOf = (agentId: string) => dir.agentById.get(agentId)?.name ?? t("channel.unknownAgent");
  const top = (
    <div className="sk-one__top">
      <PageHeader
        title={title}
        meta={t("skills.guide.about")}
        lead={
          <Button asChild variant="ghost" iconOnly aria-label={t("skills.title")}>
            <Link to="/org/$orgId/skills" params={{ orgId: org.id }}>
              <Icon name="chevronLeft" />
            </Link>
          </Button>
        }
      />
    </div>
  );
  if (!guide.data)
    return (
      <div className="page page--full sk-one">
        {top}
        {guide.isError ? (
          <ErrorState error={guide.error} onRetry={() => void guide.refetch()} />
        ) : guide.isSuccess ? (
          <EmptyState size="page" title={t("skills.one.goneTitle")} />
        ) : (
          <LoadingLine width={260} />
        )}
      </div>
    );
  const { body, files, agentIds } = guide.data;
  return (
    <div className="page page--full sk-one">
      {top}
      <div className="sk-one__grid">
        <div className="sk-one__doc">
          <div className="sk-one__body">
            <Markdown source={skillBodyToRead(body, title)} />
          </div>
          <section className="sk-side" aria-labelledby="sk-guide-topics">
            <h2 id="sk-guide-topics">{t("skills.guide.topics")}</h2>
            {files.map((file) => (
              <Disclosure key={file.path} summary={file.title}>
                <div className="sk-one__body">
                  <Markdown source={skillBodyToRead(file.text, file.title)} />
                </div>
              </Disclosure>
            ))}
          </section>
        </div>
        <aside className="sk-one__side">
          <SideList title={t("skills.one.agents")}>
            {agentIds.length === 0 && <li className="sk-side__none">{t("skills.one.nobody")}</li>}
            {agentIds.map((id) => (
              <li key={id}>
                <SideRow lead={<AgentAvatar agentId={id} name={nameOf(id)} size="sm" />} name={nameOf(id)} disabled />
              </li>
            ))}
          </SideList>
        </aside>
      </div>
    </div>
  );
}
