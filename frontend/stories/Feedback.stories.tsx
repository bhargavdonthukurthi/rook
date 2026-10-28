import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Button,
  ConfirmDialog,
  Dialog,
  FormDialog,
  FormField,
  Input,
  type DialogSize,
} from "../src/design-system";
import {
  Skeleton,
  SkeletonCard,
  SkeletonStat,
  SkeletonTableRows,
  SkeletonText,
} from "../src/design-system/skeleton";
import {
  ToastProvider,
  useToast,
  type ToastTone,
} from "../src/design-system/toast";

const meta = {
  title: "Foundation/Feedback",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <ToastProvider>
        <div className="page">
          <Story />
        </div>
      </ToastProvider>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const tones: ToastTone[] = ["success", "info", "warning", "error"];

function ToastButtons() {
  const toast = useToast();
  return (
    <>
      <h1>Toast</h1>
      <p>
        Top centre, three visible at once, auto-dismiss after 5 seconds. Errors
        persist until dismissed. Hover or focus a toast to pause it.
      </p>
      <div className="filter-bar">
        {tones.map((tone) => (
          <Button
            key={tone}
            variant="secondary"
            onClick={() =>
              toast.notify({
                tone,
                title: `${tone[0]?.toUpperCase()}${tone.slice(1)} message`,
                description: "Invoice INV-0042 was updated.",
              })
            }
          >
            {tone}
          </Button>
        ))}
        <Button
          onClick={() => {
            for (let i = 1; i <= 5; i += 1) {
              toast.notify({ tone: "info", title: `Queued toast ${i}` });
            }
          }}
        >
          Fire five (queue limit 3)
        </Button>
        <Button variant="ghost" onClick={toast.clear}>
          Clear all
        </Button>
      </div>
    </>
  );
}
export const Toasts: Story = { render: () => <ToastButtons /> };

export const Skeletons: Story = {
  render: () => (
    <>
      <h1>Skeleton shapes</h1>
      <div className="field-stack">
        <Skeleton width={160} height={16} />
        <SkeletonText lines={3} label="Loading description" />
        <SkeletonStat label="Loading total billed" />
        <SkeletonCard lines={4} label="Loading client details" />
        <SkeletonTableRows rows={4} columns={5} label="Loading invoices" />
      </div>
    </>
  ),
};

function DialogSizes() {
  const [size, setSize] = useState<DialogSize | null>(null);
  return (
    <>
      <h1>Dialog sizes</h1>
      <div className="filter-bar">
        {(["sm", "md", "lg", "full"] as const).map((value) => (
          <Button
            key={value}
            variant="secondary"
            onClick={() => setSize(value)}
          >
            Open {value}
          </Button>
        ))}
      </div>
      <Dialog
        open={size !== null}
        onOpenChange={(open) => !open && setSize(null)}
        size={size ?? "md"}
        title={`Size ${size ?? ""}`}
        description="Header, scrolling body and footer anatomy."
        footer={<Button onClick={() => setSize(null)}>Done</Button>}
      >
        <SkeletonText lines={6} label="Sample body" />
      </Dialog>
    </>
  );
}
export const DialogSizeVariants: Story = {
  name: "Dialog sizes",
  render: () => <DialogSizes />,
};

function DirtyDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <>
      <h1>Dirty prompt</h1>
      <p>Type something, then close with Esc, the X or the overlay.</p>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        dirty={name.length > 0}
        title="Rename client"
        description="Unsaved edits ask for confirmation before closing."
      >
        <FormField label="Name">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
      </Dialog>
    </>
  );
}
export const DirtyPrompt: Story = { render: () => <DirtyDialog /> };

export const ConfirmWithServerError: Story = {
  render: () => (
    <>
      <h1>Confirm dialogs</h1>
      <div className="filter-bar">
        <ConfirmDialog
          trigger={<Button variant="secondary">Server rejects</Button>}
          title="Delete invoice?"
          description="The server will refuse this request."
          confirmLabel="Delete invoice"
          onConfirm={() =>
            Promise.reject(new Error("Invoice INV-0042 has recorded payments."))
          }
        />
        <ConfirmDialog
          trigger={<Button variant="secondary">Typed confirmation</Button>}
          title="Delete organization?"
          description="This removes the organization and all of its records."
          confirmLabel="Delete organization"
          requireText="Acme Ltd"
          onConfirm={() => undefined}
        />
      </div>
    </>
  ),
};

function FormDialogExample({ fail }: { fail: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        {fail ? "Open (server error)" : "Open form dialog"}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        dirty={name.length > 0}
        title="New client"
        description="Create a client record."
        submitLabel="Create client"
        onSubmit={async () => {
          await new Promise((resolve) => setTimeout(resolve, 600));
          if (fail) throw new Error("A client with this name already exists.");
          setName("");
          setOpen(false);
        }}
      >
        <FormField label="Name" required>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
      </FormDialog>
    </>
  );
}
export const FormDialogs: Story = {
  name: "Form dialog",
  render: () => (
    <>
      <h1>Form dialog</h1>
      <div className="filter-bar">
        <FormDialogExample fail={false} />
        <FormDialogExample fail />
      </div>
    </>
  ),
};
