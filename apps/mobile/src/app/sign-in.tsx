import { LinearGradient } from "expo-linear-gradient";
import { Pencil } from "lucide-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, View } from "react-native";
import Animated, { SlideInRight } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { CodeField } from "@/components/code-field";
import { RelayMark } from "@/components/relay-mark";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { attempt, authClient } from "@/lib/auth";
import { authErrorMessage, looksLikeEmail } from "@/lib/auth-messages";
import { startDemo } from "@/lib/demo";
import { fade, radius, useColors } from "@/lib/theme";

const CODE_LENGTH = 6;
const RESEND_AFTER = 30;

/**
 * What an emailed code is for. `sign-in`: instead of a password (people who joined with Google have none).
 * `email-verification`: the right password for an account whose email isn't confirmed yet.
 */
type CodeFor = "sign-in" | "email-verification";
type Step = { name: "email" } | { name: "password" } | { name: "code"; for: CodeFor };

/** Sign in one question at a time, as on the web: email, then the password or a code sent to that email. */
export default function SignIn() {
  const colors = useColors();
  const [step, setStep] = useState<Step>({ name: "email" });
  const [email, setEmail] = useState("");
  const startAgain = () => setStep({ name: "email" });

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <LinearGradient
        pointerEvents="none"
        colors={[colors.accent, fade(colors.accent, 0)]}
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: 380 }}
      />
      <SafeAreaView style={{ flex: 1 }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ flexGrow: 1, padding: 24, paddingTop: 64, gap: 32 }}
          >
            <RelayMark size={60} />
            <Animated.View
              key={step.name}
              entering={step.name === "email" ? undefined : SlideInRight.duration(240)}
              style={{ gap: 32 }}
            >
              {step.name === "email" ? (
                <EmailStep
                  email={email}
                  onDone={(value) => {
                    setEmail(value);
                    setStep({ name: "password" });
                  }}
                />
              ) : step.name === "password" ? (
                <PasswordStep
                  email={email}
                  onChangeEmail={startAgain}
                  onCode={(purpose) => setStep({ name: "code", for: purpose })}
                />
              ) : (
                <CodeStep email={email} purpose={step.for} onChangeEmail={startAgain} />
              )}
            </Animated.View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={{ gap: 12 }}>
      <Text size="hero" weight="semibold" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

/** The email being signed in with; press to change it. */
function EmailPill({ email, onPress }: { email: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Signing in as ${email}. Change email`}
      onPress={onPress}
      hitSlop={8}
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        maxWidth: "100%",
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: radius.full,
        backgroundColor: colors.muted,
      }}
    >
      <Text size="small" numberOfLines={1} style={{ flexShrink: 1 }}>
        {email}
      </Text>
      <Pencil size={14} color={colors.mutedForeground} />
    </Pressable>
  );
}

function EmailStep({ email, onDone }: { email: string; onDone: (email: string) => void }) {
  const [value, setValue] = useState(email);
  const [error, setError] = useState<string | null>(null);

  function next() {
    const typed = value.trim().toLowerCase();
    if (!typed) return setError("Enter your email address.");
    if (!looksLikeEmail(typed)) return setError("Enter an email like name@business.com.");
    onDone(typed);
  }

  return (
    <>
      <Heading title="Sign in to Relay">
        <Text color="mutedForeground">Use the email you have in Relay.</Text>
      </Heading>
      <View style={{ gap: 16 }}>
        <TextField
          label="Email address"
          value={value}
          error={error}
          onChangeText={(text) => {
            setValue(text);
            setError(null);
          }}
          onSubmitEditing={next}
          keyboardType="email-address"
          textContentType="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
          submitBehavior="submit"
          autoFocus
        />
        <Button label="Continue" onPress={next} />
      </View>
      <Text size="small" color="mutedForeground">
        New to Relay? Accounts are made on the Relay website. Come back here once you have one.
      </Text>
      <View style={{ gap: 10 }}>
        <Button label="Look around with sample data" kind="outline" onPress={startDemo} />
        <Text size="caption" color="mutedForeground" align="center">
          A made-up dental clinic. No account needed, and nothing is sent to anyone.
        </Text>
      </View>
    </>
  );
}

function PasswordStep({
  email,
  onChangeEmail,
  onCode,
}: {
  email: string;
  onChangeEmail: () => void;
  onCode: (purpose: CodeFor) => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"password" | "code" | null>(null);

  async function signIn() {
    if (!password) return setError("Enter your password.");
    setBusy("password");
    setError(null);
    const failed = await attempt(() => authClient.signIn.email({ email, password }));
    // Signed in: the session changes and app/_layout.tsx swaps the screens.
    if (!failed) return;
    setBusy(null);
    // The server has just emailed a code to confirm the address with.
    if (failed.code === "EMAIL_NOT_VERIFIED") return onCode("email-verification");
    setError(authErrorMessage(failed));
  }

  async function sendCode() {
    setBusy("code");
    setError(null);
    const failed = await attempt(() => authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" }));
    setBusy(null);
    if (failed) return setError(authErrorMessage(failed));
    onCode("sign-in");
  }

  return (
    <>
      <Heading title="Enter your password">
        <EmailPill email={email} onPress={onChangeEmail} />
      </Heading>
      <View style={{ gap: 16 }}>
        <TextField
          label="Password"
          password
          value={password}
          error={error}
          editable={!busy}
          onChangeText={(text) => {
            setPassword(text);
            setError(null);
          }}
          onSubmitEditing={() => void signIn()}
          textContentType="password"
          autoComplete="current-password"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="go"
          submitBehavior="submit"
          autoFocus
        />
        <Button
          label={busy === "password" ? "Signing in" : "Sign in"}
          loading={busy === "password"}
          disabled={busy === "code"}
          onPress={() => void signIn()}
        />
      </View>
      <View style={{ gap: 12 }}>
        <Text size="small" color="mutedForeground">
          Joined with Google, or forgot your password? We can email you a code instead.
        </Text>
        <Button
          label="Email me a code"
          kind="quiet"
          loading={busy === "code"}
          disabled={busy === "password"}
          onPress={() => void sendCode()}
        />
      </View>
    </>
  );
}

function CodeStep({
  email,
  purpose,
  onChangeEmail,
}: {
  email: string;
  purpose: CodeFor;
  onChangeEmail: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [wait, setWait] = useState(RESEND_AFTER);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function check(otp: string) {
    setChecking(true);
    setError(null);
    setNotice(null);
    const failed = await attempt(() =>
      purpose === "sign-in"
        ? authClient.signIn.emailOtp({ email, otp })
        : authClient.emailOtp.verifyEmail({ email, otp }),
    );
    if (!failed) return;
    setChecking(false);
    setCode("");
    setError(authErrorMessage(failed));
  }

  async function resend() {
    setError(null);
    setNotice(null);
    setWait(RESEND_AFTER);
    const failed = await attempt(() => authClient.emailOtp.sendVerificationOtp({ email, type: purpose }));
    if (failed) setError(authErrorMessage(failed));
    else setNotice("New code sent.");
  }

  return (
    <>
      <Heading title="Check your email">
        <Text color="mutedForeground">
          {purpose === "sign-in"
            ? "If this email has a Relay account, a 6-digit code is on its way. It works for 10 minutes."
            : "Confirm your email first. We sent it a 6-digit code that works for 10 minutes."}
        </Text>
        <EmailPill email={email} onPress={onChangeEmail} />
      </Heading>
      <View style={{ gap: 16 }}>
        <CodeField
          length={CODE_LENGTH}
          value={code}
          error={error}
          disabled={checking}
          onChange={(digits) => {
            setCode(digits);
            setError(null);
            // The last digit is enough; nobody has to press the button.
            if (digits.length === CODE_LENGTH && digits !== code) void check(digits);
          }}
        />
        <Button
          label={checking ? "Checking" : "Sign in"}
          loading={checking}
          disabled={code.length < CODE_LENGTH}
          onPress={() => void check(code)}
        />
        {notice ? (
          <Text size="small" color="good" accessibilityLiveRegion="polite">
            {notice}
          </Text>
        ) : null}
      </View>
      <View style={{ alignItems: "flex-start", marginLeft: -20 }}>
        <Button
          label={wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
          kind="plain"
          disabled={wait > 0 || checking}
          onPress={() => void resend()}
        />
      </View>
    </>
  );
}
