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
    hasClientId: boolean;
    hasClientSecret: boolean;
  } | null;
  orgs: { id: string; name: string }[];
  pbxs: {
    fqdn: string;
    productNo: string | null;
    customerLabel: string | null;
    planName: string | null;
    planStatus: string | null;
    orgId: string | null;
    orgName: string | null;
    ignored: boolean;
    suggestedOrgId: string | null;
    extensionCount: number | null;
    trunkCount: number | null;
    inboundRouteCount: number | null;
    firmwareVersion: string | null;
    hasOpenapiClientSecret: boolean;
  }[];
}

export default function YeastarIntegration() {
  const orgScoped = getJwtClaims().scope === "organization";
  const [overview, setOverview] = useState<Overview | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [manualFqdn, setManualFqdn] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [pbxId, setPbxId] = useState<Record<string, string>>({});
  const [pbxSecret, setPbxSecret] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchWithAuth("/yeastar");
    if (!res.ok) {
      setError("Yeastar could not be loaded.");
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
    return <p className="py-12 text-center text-sm text-muted-foreground" data-testid="yeastar-org-scope">Yeastar is available to partner accounts only.</p>;
  }

  async function save() {
    try {
      await runAction({
        request: () => fetchWithAuth("/yeastar/integration", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientId: clientId || undefined,
            clientSecret: clientSecret || undefined,
          }),
        }),
        successMessage: "Yeastar connection saved",
        errorFallback: "Yeastar connection could not be saved.",
      });
      setClientId("");
      setClientSecret("");
      await load();
    } catch (err) {
      handleActionError(err, "Yeastar connection could not be saved.");
      if (!(err instanceof ActionError)) setError("Yeastar connection could not be saved.");
    }
  }

  async function syncNow() {
    try {
      await runAction({
        request: () => fetchWithAuth("/yeastar/sync", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
        successMessage: "Yeastar sync scheduled",
        errorFallback: "Yeastar sync could not be scheduled.",
      });
    } catch (err) {
      handleActionError(err, "Yeastar sync could not be scheduled.");
    }
  }

  async function addPbx() {
    if (!manualFqdn.trim()) return;
    try {
      await runAction({
        request: () => fetchWithAuth("/yeastar/pbxs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fqdn: manualFqdn }),
        }),
        successMessage: "Hosted PBX added",
        errorFallback: "Hosted PBX could not be added.",
      });
      setManualFqdn("");
      await load();
    } catch (err) {
      handleActionError(err, "Hosted PBX could not be added.");
    }
  }

  async function confirm(fqdn: string, ignored: boolean) {
    const orgId = ignored ? null : choice[fqdn] || null;
    if (!ignored && !orgId) return;
    try {
      await runAction({
        request: () => fetchWithAuth("/yeastar/pbxs/map", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fqdn, orgId, ignored }),
        }),
        successMessage: ignored ? "Hosted PBX ignored" : "Hosted PBX mapped",
        errorFallback: "Hosted PBX map could not be saved.",
      });
      await load();
    } catch (err) {
      handleActionError(err, "Hosted PBX map could not be saved.");
    }
  }

  async function savePbxSecret(fqdn: string) {
    try {
      await runAction({
        request: () => fetchWithAuth("/yeastar/pbxs/credentials", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            fqdn,
            clientId: pbxId[fqdn] || undefined,
            clientSecret: pbxSecret[fqdn] || undefined,
          }),
        }),
        successMessage: "PBX API credentials saved",
        errorFallback: "PBX API credentials could not be saved.",
      });
      setPbxId((prev) => ({ ...prev, [fqdn]: "" }));
      setPbxSecret((prev) => ({ ...prev, [fqdn]: "" }));
      await load();
    } catch (err) {
      handleActionError(err, "PBX API credentials could not be saved.");
    }
  }

  return (
    <div className="space-y-6" data-testid="yeastar-panel">
      <IntegrationPanelHeader
        icon={<Phone className="h-5 w-5" />}
        title="Yeastar"
        description="Connect the Partner Portal API, then confirm which organization each hosted Cloud PBX belongs to. A name match is only a suggestion. Inventory waits until that PBX has its own OpenAPI client."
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
          Partner Portal Client ID
          <input className="mt-1 w-full rounded border px-2 py-1" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" />
        </label>
        <label className="text-sm">
          Partner Portal Client Secret
          <input className="mt-1 w-full rounded border px-2 py-1" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="new-password" />
        </label>
        <p className="text-sm text-muted-foreground md:col-span-2">
          {overview?.integration?.hasClientSecret ? "A client secret is stored and is never shown." : "No client secret is stored yet."}
          {" "}If Partner Portal API IP restriction is on, allow this server's outbound IP. The address is not stored here.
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
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void addPbx();
        }}
      >
        <label className="text-sm grow">
          Hosted PBX host
          <input className="mt-1 w-full rounded border px-2 py-1" value={manualFqdn} onChange={(e) => setManualFqdn(e.target.value)} placeholder="prefix.example.yeastarcloud.com" autoComplete="off" />
        </label>
        <button type="submit" className="self-end rounded border px-3 py-1 text-sm">Add PBX</button>
      </form>
      <table className="w-full text-left text-sm" data-testid="yeastar-pbxs">
        <thead>
          <tr>
            <th className="py-2">Hosted PBX</th>
            <th>Organization</th>
            <th>Inventory</th>
            <th>PBX API</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {(overview?.pbxs ?? []).map((row) => (
            <tr key={row.fqdn} className="border-t">
              <td className="py-2">
                <div>{row.fqdn}</div>
                <div className="text-muted-foreground">{row.customerLabel ?? row.productNo ?? row.planName}</div>
              </td>
              <td>
                {row.ignored ? "Ignored" : row.orgName ?? "Unmapped"}
                {!row.orgId && !row.ignored && row.suggestedOrgId && (
                  <div className="text-muted-foreground">Suggested: {overview?.orgs.find((org) => org.id === row.suggestedOrgId)?.name}</div>
                )}
                {!row.orgId && !row.ignored && (
                  <select
                    className="mt-1 rounded border px-2 py-1"
                    value={choice[row.fqdn] ?? ""}
                    onChange={(e) => setChoice((prev) => ({ ...prev, [row.fqdn]: e.target.value }))}
                  >
                    <option value="">Choose organization</option>
                    {(overview?.orgs ?? []).map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
                  </select>
                )}
              </td>
              <td>
                {row.orgId
                  ? `${row.extensionCount ?? "—"} ext, ${row.trunkCount ?? "—"} trunks, ${row.inboundRouteCount ?? "—"} inbound${row.firmwareVersion ? `, ${row.firmwareVersion}` : ""}`
                  : "—"}
              </td>
              <td>
                {row.orgId && !row.ignored ? (
                  <div className="space-y-1">
                    <div className="text-muted-foreground">{row.hasOpenapiClientSecret ? "A PBX client secret is stored and is never shown." : "No PBX client secret is stored yet."}</div>
                    <input className="w-full rounded border px-2 py-1" value={pbxId[row.fqdn] ?? ""} onChange={(e) => setPbxId((prev) => ({ ...prev, [row.fqdn]: e.target.value }))} placeholder="Client ID" autoComplete="off" />
                    <input className="w-full rounded border px-2 py-1" type="password" value={pbxSecret[row.fqdn] ?? ""} onChange={(e) => setPbxSecret((prev) => ({ ...prev, [row.fqdn]: e.target.value }))} placeholder="Client Secret" autoComplete="new-password" />
                    <button type="button" className="underline" onClick={() => void savePbxSecret(row.fqdn)}>Save PBX API</button>
                  </div>
                ) : "—"}
              </td>
              <td className="space-x-2">
                {!row.orgId && !row.ignored && <button type="button" className="underline" onClick={() => void confirm(row.fqdn, false)}>Confirm map</button>}
                {!row.ignored && <button type="button" className="underline" onClick={() => void confirm(row.fqdn, true)}>Ignore</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
