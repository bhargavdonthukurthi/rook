import type { Meta, StoryObj } from "@storybook/react-vite";
import { AuthPage } from "../src/layouts";
import { Button, FormField, InlineAlert, Input } from "../src/design-system";

const meta = {
  title: "Layouts/AuthPage",
  component: AuthPage,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AuthPage>;
export default meta;
type Story = StoryObj<typeof meta>;

function AuthContent({
  pending = false,
  invalid = false,
  error = false,
  googleUnavailable = false,
}) {
  return (
    <>
      <div className="auth-form">
        <div className="field-stack">
          <FormField
            label="Email or username"
            error={invalid ? "Enter your email or username." : undefined}
            required
          >
            <Input autoComplete="username" disabled={pending} />
          </FormField>
          <FormField
            label="Password"
            error={invalid ? "Enter your password." : undefined}
            required
          >
            <Input
              type="password"
              autoComplete="current-password"
              disabled={pending}
            />
          </FormField>
        </div>
        {error && (
          <InlineAlert tone="error">
            Invalid email or password. Check your credentials and try again.
          </InlineAlert>
        )}
        <Button pending={pending}>Sign in</Button>
      </div>
      <div className="auth-alternative">
        <div className="auth-divider">
          <span>or</span>
        </div>
        <Button variant="secondary" disabled={pending || googleUnavailable}>
          Continue with Google
        </Button>
        {googleUnavailable && (
          <p className="auth-note text-secondary">
            Google sign-in is unavailable for this installation. Use your
            password.
          </p>
        )}
      </div>
    </>
  );
}
const args = {
  title: "Sign in to SoloHQ",
  description: "Welcome back. Sign in to your business workspace.",
  children: <AuthContent />,
};
export const Default: Story = { args };
export const Pending: Story = {
  args: { ...args, children: <AuthContent pending /> },
};
export const InlineValidation: Story = {
  args: { ...args, children: <AuthContent invalid /> },
};
export const ServerError: Story = {
  args: { ...args, children: <AuthContent error /> },
};
export const GoogleUnavailable: Story = {
  args: {
    ...args,
    children: <AuthContent googleUnavailable />,
  },
};
