import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { Badge, type Tone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { cardClass, mutedClass } from "@/components/ui/States";
import { formatDay, formatRange } from "@/lib/days";
import { CATEGORY_LABELS, CONDITION_LABELS } from "@/lib/toolLabels";

export type BoardTool = FunctionReturnType<typeof api.tools.list>[number];

type DayRange = { startDate: string; endDate: string };

/**
 * What to say about a tool right now. The server reports facts (the approved
 * date ranges); "right now" is judged with the viewer's own clock, which is
 * fine for a label. Whether a request is actually accepted is decided by the
 * server when it is submitted.
 */
export function describeAvailability(
  bookedRanges: DayRange[],
  today: string,
): { tone: Tone; label: string; notReturned: boolean } {
  if (bookedRanges.some((range) => range.endDate < today)) {
    return { tone: "red", label: "Not returned yet", notReturned: true };
  }
  const current = bookedRanges.find(
    (range) => range.startDate <= today && today <= range.endDate,
  );
  if (current) {
    return {
      tone: "amber",
      label: `On loan until ${formatDay(current.endDate)}`,
      notReturned: false,
    };
  }
  return { tone: "green", label: "Available", notReturned: false };
}

export function BookedDates({ ranges }: { ranges: DayRange[] }) {
  if (ranges.length === 0) {
    return null;
  }
  const shown = ranges.slice(0, 3);
  return (
    <p className={mutedClass}>
      Booked:{" "}
      {shown.map((r) => formatRange(r.startDate, r.endDate)).join(" · ")}
      {ranges.length > shown.length && ` · +${ranges.length - shown.length} more`}
    </p>
  );
}

/**
 * The viewer's own open requests for this tool, so they can see at a glance
 * that they already asked (and are not tempted to ask again). The server
 * sends only the viewer's own requests here; nobody else's are in the data.
 */
function MyRequestLines({
  requests,
  today,
}: {
  requests: BoardTool["myOpenRequests"];
  today: string;
}) {
  if (requests.length === 0) {
    return null;
  }
  return (
    <ul className="space-y-1.5 rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-950 dark:text-sky-200">
      {requests.map((request) => {
        const dates = formatRange(request.startDate, request.endDate);
        let text: string;
        if (request.status === "requested") {
          text = `You requested ${dates} · Pending`;
        } else if (request.endDate < today) {
          text = `You had this until ${formatDay(request.endDate)}. Please return it.`;
        } else if (request.startDate <= today) {
          text = `You have this until ${formatDay(request.endDate)}`;
        } else {
          text = `You have this ${dates} · Approved`;
        }
        return <li key={request.startDate}>{text}</li>;
      })}
    </ul>
  );
}

export function ToolCard({
  tool,
  today,
  onRequest,
}: {
  tool: BoardTool;
  today: string;
  onRequest: (tool: BoardTool) => void;
}) {
  const availability = describeAvailability(tool.bookedRanges, today);

  return (
    <li className={`${cardClass} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold break-words">{tool.name}</h3>
          <p className={mutedClass}>
            {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}{" "}
            condition
          </p>
        </div>
        <Badge tone={availability.tone}>{availability.label}</Badge>
      </div>

      {tool.description && (
        <p className="text-sm break-words">{tool.description}</p>
      )}
      <BookedDates ranges={tool.bookedRanges} />

      <MyRequestLines requests={tool.myOpenRequests} today={today} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span className="truncate">Lent by {tool.ownerName}</span>
          {tool.ownerTrusted && <Badge tone="blue">Trusted Lender</Badge>}
        </p>
        {tool.isMine ? (
          <Badge tone="gray">Your listing</Badge>
        ) : (
          <Button
            variant="primary"
            onClick={() => onRequest(tool)}
            disabled={availability.notReturned}
            title={
              availability.notReturned
                ? "The last borrower has not returned this yet."
                : undefined
            }
          >
            Request to borrow
          </Button>
        )}
      </div>
      {!tool.isMine && availability.notReturned && (
        <p className={mutedClass}>
          It can be requested again once the owner marks it as returned.
        </p>
      )}
    </li>
  );
}
