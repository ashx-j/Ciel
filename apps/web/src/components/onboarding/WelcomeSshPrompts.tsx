import type {
  DesktopSshHostKeyPromptRequest,
  DesktopSshPasswordPromptRequest,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useId } from "react";

import {
  SshHostKeyPromptDetails,
  useSshHostKeyPromptAnswer,
} from "../desktop/SshHostKeyPromptDialog";
import {
  SshPasswordPromptFields,
  useSshPasswordPromptForm,
} from "../desktop/SshPasswordPromptDialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { WelcomeStepFooter, WelcomeStepHeader } from "./WelcomeSteps";

interface QuestionViewProps {
  /** True once the question is answered and the page waits for what the connection does next. */
  readonly waiting: boolean;
  readonly onAccepted: () => void;
  readonly onCancelled: () => void;
}

function ConnectingLabel() {
  return (
    <>
      <Spinner />
      <T>Connecting…</T>
    </>
  );
}

/** The welcome page's own view of the question whether to trust a new machine's SSH key. */
export function WelcomeSshHostKeyView({
  request,
  waiting,
  onAccepted,
  onCancelled,
}: QuestionViewProps & {
  readonly request: DesktopSshHostKeyPromptRequest;
}) {
  const gt = useGT();
  const answer = useSshHostKeyPromptAnswer(request);
  return (
    <>
      <WelcomeStepHeader title={<T>Trust this machine?</T>}>
        <T>
          Ciel has not connected to{" "}
          <code className="text-foreground">
            <Var>{answer.target}</Var>
          </code>{" "}
          before. The machine identifies itself with this key fingerprint.
        </T>
      </WelcomeStepHeader>
      <div className="mt-8">
        <SshHostKeyPromptDetails request={request} isExpired={answer.isExpired} />
      </div>
      <WelcomeStepFooter>
        <Button
          size="xl"
          disabled={waiting || answer.isResponding || answer.isExpired}
          onClick={() => {
            onAccepted();
            answer.trust();
          }}
        >
          {waiting ? <ConnectingLabel /> : <T>Trust and connect</T>}
        </Button>
        <div className="flex">
          <Button
            variant="ghost-muted"
            disabled={waiting || answer.isResponding}
            onClick={() => {
              onCancelled();
              answer.decline();
            }}
          >
            {answer.isExpired ? gt("Dismiss") : gt("Cancel")}
          </Button>
        </div>
      </WelcomeStepFooter>
    </>
  );
}

/** The welcome page's own view of an SSH password, passphrase or verification code prompt. */
export function WelcomeSshPasswordView({
  request,
  waiting,
  onAccepted,
  onCancelled,
}: QuestionViewProps & {
  readonly request: DesktopSshPasswordPromptRequest;
}) {
  const gt = useGT();
  const promptForm = useSshPasswordPromptForm(request);
  const form = {
    ...promptForm,
    isResponding: waiting || promptForm.isResponding,
    submit: () => {
      onAccepted();
      promptForm.submit();
    },
  };
  const formId = useId();
  return (
    <>
      <WelcomeStepHeader title={<T>Sign in to this machine</T>}>
        <T>
          Enter what{" "}
          <code className="text-foreground">
            <Var>{form.target}</Var>
          </code>{" "}
          asks for. Ciel passes it to SSH and does not write it to disk.
        </T>
      </WelcomeStepHeader>
      <div className="mt-8">
        <SshPasswordPromptFields request={request} form={form} formId={formId} autoFocus />
      </div>
      <WelcomeStepFooter>
        <Button
          size="xl"
          type="submit"
          form={formId}
          disabled={form.isResponding || form.isExpired}
        >
          {waiting ? <ConnectingLabel /> : <T>Continue</T>}
        </Button>
        <div className="flex">
          <Button
            variant="ghost-muted"
            disabled={form.isResponding}
            onClick={() => {
              onCancelled();
              form.cancel();
            }}
          >
            {form.isExpired ? gt("Dismiss") : gt("Cancel")}
          </Button>
        </div>
      </WelcomeStepFooter>
    </>
  );
}
