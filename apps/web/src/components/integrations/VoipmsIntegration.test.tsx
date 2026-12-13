import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../stores/auth", () => ({
  fetchWithAuth: vi.fn(async () => new Response(JSON.stringify({
    data: {
      integration: { id: "i1", lastSyncAt: null, lastSyncStatus: "success", lastSyncError: null, hasUsername: true, hasPassword: true },
      orgs: [{ id: "11111111-1111-4111-8111-111111111111", name: "Acme Phones" }],
      subaccounts: [{
        account: "100000_desk",
        description: "Acme Phones",
        username: "desk",
        orgId: null,
        orgName: null,
        ignored: false,
        suggestedOrgId: "11111111-1111-4111-8111-111111111111",
        didCount: 0,
        options: { smsEnabled: false, cnam: false, e911: false, flat: 0, perMinute: 0 },
        closedMonth: null,
      }],
    },
  }), { status: 200 })),
}));

vi.mock("../../lib/authScope", () => ({
  getJwtClaims: () => ({ scope: "partner" }),
}));

import VoipmsIntegration from "./VoipmsIntegration";

describe("VoipmsIntegration", () => {
  it("shows a suggestion and does not treat it as a confirmed map", async () => {
    render(<VoipmsIntegration />);
    expect(await screen.findByText("100000_desk")).toBeTruthy();
    expect(screen.getByText("Unmapped")).toBeTruthy();
    expect(screen.getByText("Suggested: Acme Phones")).toBeTruthy();
    expect(screen.getByText("Confirm map")).toBeTruthy();
    expect(screen.getByText(/never shown/)).toBeTruthy();
  });
});
