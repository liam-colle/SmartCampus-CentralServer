import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthContext";
import { ApiError } from "@/lib/api";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import { Wordmark } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { localized, t } from "@/i18n";

/** What the server says when the Microsoft sign-in did not end in a session (it sends the browser back with `sso_error=<code>`). */
const SSO_ERRORS: Record<string, string> = localized({
  sso_no_account: "No account here matches your Microsoft account. Ask an administrator to create it.",
  sso_use_password: "This account uses a second factor: sign in with your password and code.",
  account_disabled: "This account is disabled.",
  sso_expired: "The Microsoft sign-in took too long. Try again.",
  sso_refused: "Microsoft refused the sign-in.",
  sso_no_email: "Microsoft did not give an email address for this account.",
});

export function LoginPage() {
  const { user, loading, providers, sessionExpired, login, completeTwoFactor } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [searchParams] = useSearchParams();
  const ssoError = searchParams.get("sso_error");
  const [error, setError] = useState<string | null>(ssoError ? (SSO_ERRORS[ssoError] ?? t("The Microsoft sign-in did not work. Try again.")) : null);
  const [busy, setBusy] = useState(false);
  // Set once the password was right and a second factor is needed.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);

  if (!loading && user) {
    const from = (location.state as { from?: string } | null)?.from ?? "/";
    return <Navigate to={from} replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const next = await login(email, password);
      if (next) setChallenge(next.challenge);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Login failed"));
    } finally {
      setBusy(false);
    }
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setError(null);
    setBusy(true);
    try {
      await completeTwoFactor(challenge, useRecovery ? { recoveryCode: code } : { code });
    } catch (err) {
      // An expired sign-in starts again from the password; a wrong code stays here to be tried again.
      if (err instanceof ApiError && err.code === "challenge_expired") setChallenge(null);
      setCode("");
      setError(err instanceof Error ? err.message : t("Login failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative grid min-h-screen place-items-center px-4">
      <LanguageSwitch className="absolute right-4 top-4 inline-flex items-center gap-1.5 text-xs text-muted-foreground" />
      <div className="w-full max-w-sm">
        <Wordmark className="mb-8 justify-center [&_img]:size-9 [&>span:last-child]:text-xl" />
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">{challenge ? t("Two-factor authentication") : t("Sign in")}</CardTitle>
            <CardDescription>{challenge ? (useRecovery ? t("Enter one of your recovery codes. Each works once.") : t("Enter the 6-digit code from your authenticator app.")) : t("Use your campus account credentials.")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {challenge ? (
              <form onSubmit={onCode} className="flex flex-col gap-4">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="code">{useRecovery ? t("Recovery code") : t("Code")}</Label>
                  <Input
                    id="code"
                    required
                    autoFocus
                    autoComplete="one-time-code"
                    inputMode={useRecovery ? "text" : "numeric"}
                    maxLength={useRecovery ? 12 : 7}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="font-mono tracking-widest"
                  />
                </div>
                {error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
                <Button type="submit" disabled={busy}>
                  {busy ? t("Checking…") : t("Verify")}
                </Button>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <button type="button" className="underline-offset-4 hover:text-foreground hover:underline" onClick={() => (setUseRecovery(!useRecovery), setCode(""), setError(null))}>
                    {useRecovery ? t("Use the authenticator app") : t("Use a recovery code")}
                  </button>
                  <button type="button" className="underline-offset-4 hover:text-foreground hover:underline" onClick={() => (setChallenge(null), setCode(""), setError(null))}>{t("Back")}</button>
                </div>
              </form>
            ) : (
            <form onSubmit={onSubmit} className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <Label htmlFor="email">{t("Email")}</Label>
                <Input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">{t("Password")}</Label>
                  <Link to="/forgot-password" className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">{t("Forgot password?")}</Link>
                </div>
                <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              {sessionExpired && !error && (
                <p role="status" className="text-sm text-muted-foreground">{t("Your session expired. Please sign in again.")}</p>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={busy}>
                {busy ? t("Signing in…") : t("Sign in")}
              </Button>
            </form>
            )}

            {!challenge && providers.azure && (
              <>
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />{t("or")}<span className="h-px flex-1 bg-border" />
                </div>
                <Button variant="outline" asChild>
                  <a href="/api/auth/azure/login">{t("Sign in with Microsoft")}</a>
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
