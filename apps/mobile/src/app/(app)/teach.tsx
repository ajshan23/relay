import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { Button } from "@/components/button";
import { ModalScreen } from "@/components/modal-screen";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { type Teach, useTeach } from "@/lib/agent";
import { errorText } from "@/lib/api";

/** A question and its answer, for the AI agent to know from now on. */
export default function TeachAgent() {
  const p = useLocalSearchParams<{
    branch: string;
    from: Teach["from"];
    id?: string;
    question?: string;
    answer?: string;
  }>();
  const [question, setQuestion] = useState(p.question ?? "");
  const [answer, setAnswer] = useState(p.answer ?? "");
  const teach = useTeach(p.branch);
  const ready = question.trim().length >= 3 && !!answer.trim();
  return (
    <ModalScreen
      title={
        p.from === "new" ? "Teach something new" : p.from === "lesson" ? "Use this answer" : "Answer it once"
      }
      footer={
        <View style={{ gap: 10 }}>
          {teach.error ? (
            <Text size="small" color="destructive" accessibilityRole="alert">
              {errorText(teach.error)}
            </Text>
          ) : null}
          <Button
            label="Save"
            disabled={!ready}
            loading={teach.isPending}
            onPress={() => {
              const words = { question: question.trim(), answer: answer.trim() };
              teach.mutate(
                p.from !== "new" && p.id ? { ...words, from: p.from, id: p.id } : { ...words, from: "new" },
                {
                  onSuccess: () => {
                    if (Platform.OS !== "web")
                      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                    if (router.canGoBack()) router.back();
                    else router.replace("/agent");
                  },
                },
              );
            }}
          />
        </View>
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ gap: 18, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 24 }}
      >
        <TextField
          label="Question"
          placeholder="Do you open on Sundays?"
          value={question}
          onChangeText={setQuestion}
          autoFocus={p.from === "new"}
          maxLength={500}
          multiline
          style={{ paddingVertical: 14 }}
        />
        <TextField
          label="Answer"
          placeholder="The answer customers should get"
          value={answer}
          onChangeText={setAnswer}
          autoFocus={p.from === "gap"}
          maxLength={4000}
          multiline
          style={{ minHeight: 130, paddingVertical: 14, textAlignVertical: "top" }}
        />
        <Text size="small" color="mutedForeground">
          The AI agent uses it in every chat of this branch. Don't write anything a customer shouldn't read.
        </Text>
      </ScrollView>
    </ModalScreen>
  );
}
