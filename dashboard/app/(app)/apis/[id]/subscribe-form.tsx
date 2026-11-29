"use client";

import { Plus } from "lucide-react";
import { useActionState } from "react";
import { subscribe } from "@/app/actions/applications";
import { tierLabel } from "@/lib/tiers";

interface SubscribeFormProps {
  apiId: string;
  applications: { id: string; name: string }[];
  tiers: string[];
}

export function SubscribeForm({ apiId, applications, tiers }: SubscribeFormProps) {
  const [state, formAction, pending] = useActionState(subscribe.bind(null, apiId), {});

  return (
    <form action={formAction} className="flex flex-col gap-3">
      {state.error && (
        <p role="alert" className="notice-error">
          {state.error}
        </p>
      )}
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span className="field-label">Application</span>
          <select
            className="field"
            name="applicationId"
            required
            defaultValue={state.fields?.applicationId ?? applications[0]?.id}
          >
            {applications.map((app) => (
              <option key={app.id} value={app.id}>
                {app.name}
              </option>
            ))}
          </select>
        </label>
        {tiers.length === 1 ? (
          <div className="flex flex-col gap-1">
            <span className="field-label">Tier</span>
            <input type="hidden" name="throttlingPolicy" value={tiers[0]} />
            <span className="text-sm" title={tiers[0]}>{tierLabel(tiers[0])}</span>
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="field-label">Tier</span>
            <select
              className="field"
              name="throttlingPolicy"
              required
              defaultValue={state.fields?.throttlingPolicy ?? tiers[0]}
            >
              {tiers.map((tier) => (
                <option key={tier} value={tier}>
                  {tierLabel(tier)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" className="button-primary" disabled={pending}>
          <Plus aria-hidden className="size-4" />
          {pending ? "Subscribing…" : "Subscribe"}
        </button>
      </div>
    </form>
  );
}
