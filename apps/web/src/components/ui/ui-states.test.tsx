import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Badge } from "./badge.js";
import { Button } from "./button.js";
import { Checkbox } from "./checkbox.js";
import { ConfirmDialog } from "./confirm-dialog.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./dialog.js";
import { Field } from "./field.js";
import { Input } from "./input.js";
import { Switch } from "./switch.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs.js";
import { renderWithProviders } from "../../test/render.js";

describe("design-system primitives: interactive states", () => {
  it("Button fires clicks, blocks them while disabled, and exposes loading", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick}>Save</Button>
        <Button disabled onClick={onClick}>
          Disabled
        </Button>
        <Button loading>Working</Button>
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onClick).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Disabled" }));
    expect(onClick).toHaveBeenCalledTimes(1);

    const loading = screen.getByRole("button", { name: /Working/ });
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading).toBeDisabled();
  });

  it("Field renders an announced error and Input forwards aria-invalid", () => {
    render(
      <Field label="Email" htmlFor="email-field" error="Enter a valid email">
        <Input id="email-field" aria-invalid="true" />
      </Field>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email");
    expect(screen.getByLabelText(/email/i)).toHaveAttribute("aria-invalid", "true");
  });

  it("Switch and Checkbox toggle via keyboard-friendly clicks", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [on, setOn] = useState(false);
      const [checked, setChecked] = useState(false);
      return (
        <>
          <Switch aria-label="Feature flag" checked={on} onCheckedChange={setOn} />
          <Checkbox
            aria-label="Agree"
            checked={checked}
            onCheckedChange={(value) => setChecked(value === true)}
          />
        </>
      );
    }
    render(<Harness />);

    const toggle = screen.getByRole("switch", { name: "Feature flag" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");

    const checkbox = screen.getByRole("checkbox", { name: "Agree" });
    await user.click(checkbox);
    expect(checkbox).toHaveAttribute("aria-checked", "true");
  });

  it("Tabs switch panels on click", async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="one">
        <TabsList aria-label="Sections">
          <TabsTrigger value="one">One</TabsTrigger>
          <TabsTrigger value="two">Two</TabsTrigger>
        </TabsList>
        <TabsContent value="one">First panel</TabsContent>
        <TabsContent value="two">Second panel</TabsContent>
      </Tabs>,
    );

    expect(screen.getByText("First panel")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("Second panel")).toBeVisible();
  });

  it("Dialog opens from its trigger and closes on Escape", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Open</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Adjust things here.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByText("Adjust things here.")).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("ConfirmDialog gates confirmation behind typed input", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Delete project?"
          description={<p>This cannot be undone.</p>}
          confirmLabel="Delete"
          typedConfirmation="alpha"
          onConfirm={() => {
            onConfirm();
            setOpen(false);
          }}
        />
      );
    }
    renderWithProviders(<Harness />);

    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm).toBeDisabled();

    await user.type(screen.getByLabelText(/Type alpha to confirm/i), "alp");
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Type alpha to confirm/i), "ha");
    expect(confirm).toBeEnabled();

    await user.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("Badge exposes tone classes for status communication", () => {
    render(<Badge tone="success">Live</Badge>);
    const badge = screen.getByText("Live");
    expect(badge.className).toContain("text-accent-strong");
  });
});
