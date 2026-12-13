import { useCallback, useEffect, useState } from "react";
import { Phone } from "lucide-react";
import { fetchWithAuth } from "../../stores/auth";
import { runAction, handleActionError, ActionError } from "../../lib/runAction";
import { getJwtClaims } from "../../lib/authScope";
import { IntegrationPanelHeader } from "./IntegrationPanelHeader";

interface Overview {
  integration: {
    id: string;
    lastSyncAt: string | null;
    lastSyncStatus: string | null;
    lastSyncError: string | null;
    hasUsername: boolean;
    hasPassword: boolean;
  } | null;
  orgs: { id: string; name: string }[];
  subaccounts: {
    account: string;
    description: string | null;
    username: string | null;
    orgId: string | null;
    orgName: string | null;
    ignored: boolean;
    suggestedOrgId: string | null;
    didCount: number;
    options: { smsEnabled: boolean; cnam: boolean; e911: boolean; flat: number; perMinute: number };
    closedMonth: {
      periodStart: string;
      periodEnd: string;
      answeredBilledSeconds: number;
      amount: string | null;
      amountField: string;
      billingStatus: string;
    } | null;
  }[];
}

export default function VoipmsIntegration() {
  const orgScoped = getJwtClaims().scope === "organization";
  const [overview, setOverview] = useState<Overview | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchWithAuth("/voipms");
    if (!res.ok) {
      setError("VoIP.ms could not be loaded.");
      return;
    }
    const body = await res.json() as { data: Overview };
    setOverview(body.data);
    setError(null);
  }, []);

  useEffect(() => {
    if (!orgScoped) void load();
  }, [load, orgScoped]);

  if (orgScoped) {
    return <p className="py-12 text-center text-sm text-muted-foreground" data-testid="voipms-org-scope">VoIP.ms is available to partner accounts only.</p>;
  }

  async function save() {
    try {
      await runAction({
        request: () => fetchWithAuth("/voipms/integration", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiUsername: username || undefined,
            apiPassword: password || undefined,
          }),
        }),
        successMessage: "VoIP.ms connection saved",
        errorFallback: "VoIP.ms connection could not be saved.",
      });
      setUsername("");
      setPassword("");
      await load();
    } catch (err) {
      handleActionError(err, "VoIP.ms connection could not be saved.");
      if (!(err instanceof ActionError)) setError("VoIP.ms connection could not be saved.");
    }
  }

  async function syncNow() {
    try {
      await runAction({
        request: () => fetchWithAuth("/voipms/sync", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
        successMessage: "VoIP.ms sync scheduled",
        errorFallback: "VoIP.ms sync could not be scheduled.",
      });
    } catch (err) {
      handleActionError(err, "VoIP.ms sync could not be scheduled.");
    }
  }

  async function confirm(account: string, ignored: boolean) {
    const orgId = ignored ? null : choice[account] || null;
    if (!ignored && !orgId) return;
    try {
      await runAction({
        request: () => fetchWithAuth("/voipms/subaccounts/map", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ account, orgId, ignored }),
        }),
        successMessage: ignored ? "Sub-account ignored" : "Sub-account mapped",
        errorFallback: "Sub-account map could not be saved.",
      });
      await load();
    } catch (err) {
      handleActionError(err, "Sub-account map could not be saved.");
    }
  }

  return (
    <div className="space-y-6" data-testid="voipms-panel">
      <IntegrationPanelHeader
        icon={<Phone className="h-5 w-5" />}
        title="VoIP.ms"
        description="Connect the main VoIP.ms account, then confirm which organization each sub-account belongs to. A name match is only a suggestion."
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <form
        className="grid gap-3 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="text-sm">
          API username
          <input className="mt-1 w-full rounded border px-2 py-1" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </label>
        <label className="text-sm">
          API password
          <input className="mt-1 w-full rounded border px-2 py-1" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        <p className="text-sm text-muted-foreground md:col-span-2">
          {overview?.integration?.hasPassword ? "A password is stored and is never shown." : "No password is stored yet."}
          {" "}Whitelist this server's outbound IP in the VoIP.ms portal. The address is not stored here.
        </p>
        <div className="flex gap-2 md:col-span-2">
          <button type="submit" className="rounded bg-primary px-3 py-1 text-sm text-primary-foreground">Save connection</button>
          <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => void syncNow()}>Sync now</button>
        </div>
      </form>
      {overview?.integration && (
        <p className="text-sm text-muted-foreground">
          Last sync: {overview.integration.lastSyncStatus ?? "never"}
          {overview.integration.lastSyncError ? ` — ${overview.integration.lastSyncError}` : ""}
        </p>
      )}
      <table className="w-full text-left text-sm" data-testid="voipms-subaccounts">
        <thead>
          <tr>
            <th className="py-2">Sub-account</th>
            <th>Organization</th>
            <th>DIDs</th>
            <th>Options</th>
            <th>Closed month</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {(overview?.subaccounts ?? []).map((row) => (
            <tr key={row.account} className="border-t">
              <td className="py-2">
                <div>{row.account}</div>
                <div className="text-muted-foreground">{row.description}</div>
              </td>
              <td>
                {row.ignored ? "Ignored" : row.orgName ?? "Unmapped"}
                {!row.orgId && !row.ignored && row.suggestedOrgId && (
                  <div className="text-muted-foreground">Suggested: {overview?.orgs.find((org) => org.id === row.suggestedOrgId)?.name}</div>
                )}
                {!row.orgId && !row.ignored && (
                  <select
                    className="mt-1 rounded border px-2 py-1"
                    value={choice[row.account] ?? ""}
                    onChange={(e) => setChoice((prev) => ({ ...prev, [row.account]: e.target.value }))}
                  >
                    <option value="">Choose organization</option>
                    {(overview?.orgs ?? []).map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
                  </select>
                )}
              </td>
              <td>{row.orgId ? row.didCount : "—"}</td>
              <td>
                {row.orgId
                  ? `SMS ${row.options.smsEnabled ? "on" : "off"}, CNAM ${row.options.cnam ? "on" : "off"}, e911 ${row.options.e911 ? "on" : "off"}, flat ${row.options.flat}, per minute ${row.options.perMinute}`
                  : "—"}
              </td>
              <td>
                {row.closedMonth
                  ? `${row.closedMonth.periodStart}: ${row.closedMonth.answeredBilledSeconds}s, ${row.closedMonth.amount ?? "unpriced"} (${row.closedMonth.amountField})`
                  : "—"}
              </td>
              <td className="space-x-2">
                {!row.orgId && !row.ignored && <button type="button" className="underline" onClick={() => void confirm(row.account, false)}>Confirm map</button>}
                {!row.ignored && <button type="button" className="underline" onClick={() => void confirm(row.account, true)}>Ignore</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
