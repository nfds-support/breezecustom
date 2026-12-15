import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../stores/auth", () => ({
  fetchWithAuth: vi.fn(async () => new Response(JSON.stringify({
    data: {
      integration: { id: "i1", lastSyncAt: null, lastSyncStatus: "success", lastSyncError: null, hasClientId: true, hasClientSecret: true },
      orgs: [{ id: "11111111-1111-4111-8111-111111111111", name: "Acme Phones" }],
      pbxs: [{
        fqdn: "docs.test.yeastarcloud.com",
        productNo: "3658B4311196UZ4A",
        customerLabel: "Acme Phones",
        planName: "Ultimate Plan",
        planStatus: "subscribing",
        orgId: null,
        orgName: null,
        ignored: false,
        suggestedOrgId: "11111111-1111-4111-8111-111111111111",
        extensionCount: null,
        trunkCount: null,
        inboundRouteCount: null,
        firmwareVersion: null,
        hasOpenapiClientSecret: false,
      }],
    },
  }), { status: 200 })),
}));

vi.mock("../../lib/authScope", () => ({
  getJwtClaims: () => ({ scope: "partner" }),
}));

import YeastarIntegration from "./YeastarIntegration";

describe("YeastarIntegration", () => {
  it("shows a suggestion and does not treat it as a confirmed map", async () => {
    render(<YeastarIntegration />);
    expect(await screen.findByText("docs.test.yeastarcloud.com")).toBeTruthy();
    expect(screen.getByText("Unmapped")).toBeTruthy();
    expect(screen.getByText("Suggested: Acme Phones")).toBeTruthy();
    expect(screen.getByText("Confirm map")).toBeTruthy();
    expect(screen.getByText(/never shown/)).toBeTruthy();
  });
});
