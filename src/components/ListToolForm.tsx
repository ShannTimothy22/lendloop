"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "../../convex/_generated/api";
import { TOOL_DESCRIPTION_MAX, TOOL_NAME_MAX } from "../../convex/limits";
import { errorMessage } from "@/lib/errors";
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "@/lib/toolLabels";
import { useCurrentUser } from "./CurrentUserProvider";

const field =
  "mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm shadow-xs focus:border-emerald-600 focus:outline-2 focus:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-900";

type Feedback = { kind: "success" | "error"; text: string };

/**
 * TEMPORARY form for testing the sign-in -> list a tool -> public list flow.
 * It will be replaced by the real "My listings" view.
 *
 * What the form sends is { name, category, condition, description } and
 * nothing about who is listing: the server takes the owner from the session.
 * The maxLength attributes and `required` only save a round trip; the same
 * limits are enforced in tools.create, which is what actually protects the
 * data, since anyone can call the mutation without going through this form.
 */
export function ListToolForm() {
  const current = useCurrentUser();
  const createTool = useMutation(api.tools.create);

  const [name, setName] = useState("");
  const [category, setCategory] = useState<ToolCategory>("power_tools");
  const [condition, setCondition] = useState<ToolCondition>("good");
  const [description, setDescription] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  // Rendered only for a registered, signed-in user. Hiding the form is not
  // what stops an anonymous visitor from listing a tool: userMutation is.
  if (current.status !== "ready") {
    return null;
  }

  async function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFeedback(null);
    try {
      await createTool({ name, category, condition, description });
      setFeedback({ kind: "success", text: `"${name.trim()}" is now listed.` });
      setName("");
      setDescription("");
    } catch (error) {
      setFeedback({
        kind: "error",
        text: errorMessage(error, "Something went wrong. Please try again."),
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="list-a-tool" className="space-y-4">
      <div>
        <h2 id="list-a-tool" className="text-lg font-semibold">
          List a tool
        </h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Temporary form for testing. Your listing appears above right away.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800"
      >
        <label className="block text-sm font-medium">
          Name
          <input
            className={field}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={TOOL_NAME_MAX}
            placeholder="Cordless drill"
            required
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            Category
            <select
              className={field}
              value={category}
              onChange={(event) =>
                setCategory(event.target.value as ToolCategory)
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
              className={field}
              value={condition}
              onChange={(event) =>
                setCondition(event.target.value as ToolCondition)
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
            className={field}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={TOOL_DESCRIPTION_MAX}
            rows={3}
            placeholder="18V, two batteries, comes with a bit set."
          />
        </label>

        <div className="flex items-center gap-4">
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? "Listing…" : "List tool"}
          </button>
          <p
            aria-live="polite"
            className={
              feedback?.kind === "error"
                ? "text-sm text-red-700 dark:text-red-400"
                : "text-sm text-emerald-700 dark:text-emerald-400"
            }
          >
            {feedback?.text}
          </p>
        </div>
      </form>
    </section>
  );
}
