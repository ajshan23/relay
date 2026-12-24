/** @jsxRuntime automatic */
/** @jsxImportSource react */
import type { SetupStage } from "@relay/core/first-day";
import { ActionButton, FallbackLink, Heading, Layout, Paragraph } from "./layout";

export type FinishSetupProps = {
  stage: SetupStage;
  agentName: string;
  organizationName: string;
  /** What she already knows, in a few words: "12 services and prices", "your opening hours". */
  knows: string[];
  url: string;
  unsubscribeUrl: string;
};

const list = (items: string[]) =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** The one next step, by where they stopped. */
export function finishSetupWords(d: Pick<FinishSetupProps, "stage" | "agentName" | "knows">) {
  const her = d.agentName;
  const knows = d.knows.length ? `She already knows ${list(d.knows)}.` : "";
  return {
    learn: {
      title: `${her} can learn your business in about a minute`,
      text: [
        `Give ${her} your website or a photo of your price list. She reads it, and you can ask her what your customers ask you.`,
        "Nothing goes to customers. It's only you and her until you say so.",
      ],
      button: `Let ${her} learn`,
    },
    connect: {
      title: `${her} is ready for your WhatsApp`,
      text: [
        `${knows} Connect your WhatsApp number and she can start helping there.`.trim(),
        "She answers no one until you decide who she should answer.",
      ],
      button: "Connect WhatsApp",
    },
    test: {
      title: `Try ${her} on your real WhatsApp number`,
      text: [
        `Your number is connected. ${knows}`.trim(),
        "Send her a message from another phone. She answers only you, so customers notice nothing.",
      ],
      button: "Test on WhatsApp",
    },
    choose: {
      title: `${her} is answering only you`,
      text: [
        `You've tested ${her} on your number. Happy with her answers? Choose who she helps: everyone, or only customers who write when you're closed.`,
        "You can step into any chat, and pause her at any time.",
      ],
      button: "Choose who she answers",
    },
  }[d.stage];
}

/** One reminder, ever, for a business that stopped halfway through setting up. */
export default function FinishSetup(d: FinishSetupProps) {
  const w = finishSetupWords(d);
  return (
    <Layout
      preview={w.text[0] ?? w.title}
      unsubscribe={{
        why: `You get this because you set up ${d.organizationName} on Relay. We won't remind you again.`,
        url: d.unsubscribeUrl,
      }}
    >
      <Heading>{w.title}</Heading>
      {w.text.map((t) => (
        <Paragraph key={t}>{t}</Paragraph>
      ))}
      <ActionButton href={d.url}>{w.button}</ActionButton>
      <FallbackLink href={d.url} />
    </Layout>
  );
}

FinishSetup.PreviewProps = {
  stage: "connect",
  agentName: "Mira",
  organizationName: "Harbour Dental",
  knows: ["12 services and prices", "your opening hours", "your address"],
  url: "http://localhost:3200/settings/channels",
  unsubscribeUrl: "http://localhost:3200/u/sample",
} satisfies FinishSetupProps;
