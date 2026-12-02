"use client";

import { useState } from "react";
import {
  TOOL_DESCRIPTION_MAX,
  TOOL_NAME_MAX,
} from "../../../convex/limits";
import { Button } from "@/components/ui/Button";
import { InlineError, fieldClass } from "@/components/ui/States";
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "@/lib/toolLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";

export type ToolValues = {
  name: string;
  category: ToolCategory;
  condition: ToolCondition;
  description: string;
};

const EMPTY: ToolValues = {
  name: "",
  category: "power_tools",
  condition: "good",
  description: "",
};

/**
 * The form for creating and editing a listing.
 *
 * It collects the four editable fields and nothing about who owns the tool:
 * the server takes the owner from the session on create and never changes it
 * on update. `required` and `maxLength` only save a round trip; the same
 * limits are enforced in tools.create / tools.update, since a signed-in user
 * can call those without this form.
 */
export function ToolForm({
  initial = EMPTY,
  submitLabel,
  pendingLabel,
  onSubmit,
  onDone,
  onCancel,
}: {
  initial?: ToolValues;
  submitLabel: string;
  pendingLabel: string;
  onSubmit: (values: ToolValues) => Promise<unknown>;
  /** Called after a successful save. */
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<ToolValues>(initial);
  const { pending, error, run } = useAsyncAction();
  const set = <K extends keyof ToolValues>(key: K, value: ToolValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  async function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run("save", () => onSubmit(values))) {
      onDone();
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <label className="block text-sm font-medium">
        Name
        <input
          className={fieldClass}
          value={values.name}
          onChange={(event) => set("name", event.target.value)}
          maxLength={TOOL_NAME_MAX}
          placeholder="Cordless drill"
          required
        />
      </label>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">
          Category
          <select
            className={fieldClass}
            value={values.category}
            onChange={(event) =>
              set("category", event.target.value as ToolCategory)
            }
          >
            {TOOL_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {CATEGORY_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="block text-sm font-medium">
          Condition
          <select
            className={fieldClass}
            value={values.condition}
            onChange={(event) =>
              set("condition", event.target.value as ToolCondition)
            }
          >
            {TOOL_CONDITIONS.map((value) => (
              <option key={value} value={value}>
                {CONDITION_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="block text-sm font-medium">
        Short description
        <textarea
          className={fieldClass}
          value={values.description}
          onChange={(event) => set("description", event.target.value)}
          maxLength={TOOL_DESCRIPTION_MAX}
          rows={3}
          placeholder="18V, two batteries, comes with a bit set."
        />
      </label>

      <InlineError message={error} />

      <div className="flex flex-wrap justify-end gap-3">
        {onCancel && (
          <Button onClick={onCancel} disabled={pending !== null}>
            Cancel
          </Button>
        )}
        <Button
          type="submit"
          variant="primary"
          pending={pending !== null}
          pendingLabel={pendingLabel}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
