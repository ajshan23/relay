/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { Link, Section, Text } from "@react-email/components";
import { ActionButton, brand, Heading, Layout, Paragraph, Small } from "./layout";

export type FirstMorningProps = {
  agentName: string;
  organizationName: string;
  /** Customers' chats she answered in. */
  chats: number;
  /** Of those, the ones while the business was closed. Null when its opening hours aren't known. */
  afterClosing: number | null;
  /** Bookings she made. */
  bookings: number;
  /** Chats she passed to the team. */
  handedOver: number;
  /** A few questions she couldn't answer, and how many there were in all. */
  questions: string[];
  questionCount: number;
  yesterdayUrl: string;
  improveUrl: string;
  unsubscribeUrl: string;
};

const chatsWord = (n: number) => (n === 1 ? "1 chat" : `${n.toLocaleString("en-US")} chats`);

export function firstMorningTitle(d: FirstMorningProps): string {
  const after =
    d.afterClosing && d.afterClosing < d.chats
      ? `, ${d.afterClosing.toLocaleString("en-US")} after closing`
      : d.afterClosing
        ? " after closing"
        : "";
  return `${d.agentName} answered ${chatsWord(d.chats)} yesterday${after}`;
}

/** The morning after the AI agent's first day with customers: what she did, and what she needs. */
export default function FirstMorning(d: FirstMorningProps) {
  const facts: [number, string][] = [
    [d.chats, d.chats === 1 ? "chat answered" : "chats answered"],
    ...(d.afterClosing === null ? [] : ([[d.afterClosing, "while you were closed"]] as [number, string][])),
    ...(d.bookings
      ? ([[d.bookings, d.bookings === 1 ? "booking made" : "bookings made"]] as [number, string][])
      : []),
    [d.handedOver, "passed to your team"],
  ];
  return (
    <Layout
      preview={
        d.questionCount
          ? `${d.agentName}'s first day at ${d.organizationName}, and what she couldn't answer.`
          : `${d.agentName}'s first day at ${d.organizationName}.`
      }
      unsubscribe={{
        why: `You get this because you run ${d.organizationName} on Relay.`,
        url: d.unsubscribeUrl,
      }}
    >
      <Heading>{firstMorningTitle(d)}</Heading>
      <Paragraph>
        That was {d.agentName}'s first day with customers at {d.organizationName}. Here is how it went.
      </Paragraph>
      <Section
        style={{ backgroundColor: brand.lilac, borderRadius: 10, padding: "6px 18px", marginBottom: 20 }}
      >
        <table role="presentation" cellPadding={0} cellSpacing={0} width="100%">
          <tbody>
            {facts.map(([n, words]) => (
              <tr key={words}>
                <td
                  style={{
                    padding: "8px 14px 8px 0",
                    width: 1,
                    whiteSpace: "nowrap",
                    fontSize: 20,
                    fontWeight: 600,
                    color: brand.violet,
                  }}
                >
                  {n.toLocaleString("en-US")}
                </td>
                <td style={{ padding: "8px 0", fontSize: 15, color: brand.ink }}>{words}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      {d.questions.length ? (
        <>
          <Paragraph>
            {d.questionCount === 1
              ? "There was one thing she couldn't answer:"
              : `There were ${d.questionCount} things she couldn't answer${d.questions.length < d.questionCount ? ", like" : ""}:`}
          </Paragraph>
          {d.questions.map((q) => (
            <Text
              key={q}
              style={{
                fontSize: 15,
                lineHeight: "22px",
                color: brand.ink,
                margin: "0 0 10px",
                paddingLeft: 12,
                borderLeft: `3px solid ${brand.line}`,
              }}
            >
              {q}
            </Text>
          ))}
          <Paragraph>Answer them once and she knows next time.</Paragraph>
          <ActionButton href={d.improveUrl}>Teach {d.agentName}</ActionButton>
          <Small>
            Or{" "}
            <Link href={d.yesterdayUrl} style={{ color: brand.violet }}>
              see all of yesterday
            </Link>
            .
          </Small>
        </>
      ) : (
        <>
          <Paragraph>She found an answer to every question.</Paragraph>
          <ActionButton href={d.yesterdayUrl}>See yesterday</ActionButton>
        </>
      )}
    </Layout>
  );
}

FirstMorning.PreviewProps = {
  agentName: "Mira",
  organizationName: "Harbour Dental",
  chats: 14,
  afterClosing: 9,
  bookings: 2,
  handedOver: 3,
  questions: ["Do you take Daman insurance?", "Is there parking for a van?"],
  questionCount: 4,
  yesterdayUrl: "http://localhost:3200/today?view=yesterday",
  improveUrl: "http://localhost:3200/agents?view=improve",
  unsubscribeUrl: "http://localhost:3200/u/sample",
} satisfies FirstMorningProps;
