"use client";

import { useActionState, useState } from "react";
import { logoutEverywhere } from "@/app/actions/auth";

export function SignOutEverywhere() {
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState(logoutEverywhere, {});

  return (
    <div className="flex flex-col items-start gap-3">
      {state.error && (
        <p role="alert" className="notice-error">
          {state.error}
        </p>
      )}
      {confirming ? (
        <form action={formAction} className="flex flex-wrap items-center gap-3">
          <span className="text-sm">Sign out of every device, this one included?</span>
          <button type="submit" className="button-danger" disabled={pending}>
            {pending ? "Signing out…" : "Yes, sign out everywhere"}
          </button>
          <button
            type="button"
            className="button-secondary"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Cancel
          </button>
        </form>
      ) : (
        <button type="button" className="button-secondary" onClick={() => setConfirming(true)}>
          Sign out everywhere…
        </button>
      )}
    </div>
  );
}
