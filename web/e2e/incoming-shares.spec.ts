import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { accountsSession, BASE, runAccounts, sameOrigin, signIn } from "./support";

test("incoming shares are open by default and the recipient can restrict and reopen them", async ({ browser }) => {
  const context = await accountsSession(browser, "friend");
  const sender = await accountsSession(browser, "carbon");
  try {
    const accounts = runAccounts();
    const page = await context.newPage();
    await signIn(page, accounts.friend.email, "/settings");
    await signIn(await sender.newPage(), accounts.carbon.email, "/files");
    const review = page.getByRole("switch", { name: "Review shares from new people" });
    await expect(review).not.toBeChecked();
    const shareNewFolder = () => sender.request.post(`${BASE}/api/v1/entries`, {
      headers: sameOrigin({ "Idempotency-Key": randomUUID() }),
      data: {
        name: `incoming-${randomUUID()}`,
        invitees: [{ principal: { type: "carbon", id: accounts.friend.id }, access: ["read"], inherit: true }],
      },
    });
    expect((await shareNewFolder()).status()).toBe(201);
    await review.click();
    await expect(review).toBeChecked();
    await page.reload();
    await expect(review).toBeChecked();
    const uploaded = await sender.request.post(`${BASE}/api/v1/uploads`, {
      headers: sameOrigin({ "Idempotency-Key": randomUUID() }),
      multipart: { file: { name: `review-${randomUUID()}.txt`, mimeType: "text/plain", buffer: Buffer.from("Approved file contents") } },
    });
    expect(uploaded.status()).toBe(201);
    const firstFile = await uploaded.json();
    const first = await sender.request.post(`${BASE}/api/v1/entries/${firstFile.id}/invitations`, {
      headers: sameOrigin({ "Idempotency-Key": randomUUID() }),
      data: { principal: { type: "carbon", id: accounts.friend.id }, access: ["read"], inherit: false },
    });
    expect(first.status()).toBe(202);
    const second = await shareNewFolder();
    expect(second.status()).toBe(201);
    const secondFolder = await second.json();
    const read = (id: string) => context.request.get(`${BASE}/api/v1/entries/${id}`);
    const download = () => context.request.get(`${BASE}/api/v1/entries/${firstFile.id}/download`);
    expect((await download()).status()).toBe(404);
    await page.goto("/shared");
    const pending = page.getByRole("region", { name: "Waiting for review" });
    const firstRow = pending.getByRole("listitem").filter({ hasText: firstFile.name });
    await firstRow.getByRole("button", { name: `Accept ${firstFile.name}` }).click();
    await expect(firstRow).toHaveCount(0);
    expect(await (await download()).text()).toBe("Approved file contents");
    expect((await read(secondFolder.id)).status()).toBe(404);
    const third = await (await shareNewFolder()).json();
    await pending.getByRole("button", { name: `Actions for ${secondFolder.name}` }).click();
    await pending.getByRole("button", { name: /^Always allow / }).click();
    await expect(pending).toHaveCount(0);
    expect((await read(third.id)).status()).toBe(200);
    const direct = await (await shareNewFolder()).json();
    expect((await read(direct.id)).status()).toBe(200);
    await page.goto("/settings");
    const senders = page.getByRole("region", { name: "Always allowed" });
    await senders.getByRole("button", { name: /^Actions for / }).click();
    await senders.getByRole("button", { name: "Stop allowing" }).click();
    await expect(senders.getByRole("button", { name: /^Actions for / })).toHaveCount(0);
    const final = await (await shareNewFolder()).json();
    expect((await read(final.id)).status()).toBe(404);
    await page.getByRole("combobox", { name: "Name or ID" }).fill(accounts.carbon.id);
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(senders.getByRole("button", { name: /^Actions for / })).toBeVisible();
    expect((await read(final.id)).status()).toBe(200);
    await senders.getByRole("button", { name: /^Actions for / }).click();
    await senders.getByRole("button", { name: "Stop allowing" }).click();
    await expect(senders.getByRole("button", { name: /^Actions for / })).toHaveCount(0);

    const connected = await context.request.put(`${BASE}/api/v1/contacts/connection`, {
      headers: sameOrigin(), data: { enabled: true },
    });
    expect(connected.ok()).toBeTruthy();
    const contact = await context.request.post(`${BASE}/api/v1/contacts`, {
      headers: sameOrigin(), data: { id: accounts.carbon.id, name: "Incoming share sender", trust: 1 },
    });
    expect(contact.ok()).toBeTruthy();
    const disconnected = await context.request.put(`${BASE}/api/v1/contacts/connection`, {
      headers: sameOrigin(), data: { enabled: false },
    });
    expect(disconnected.ok()).toBeTruthy();
    const signedOut = await context.request.post(`${BASE}/auth/sign-out`, { headers: sameOrigin() });
    expect(signedOut.ok()).toBeTruthy();
    expect((await shareNewFolder()).status()).toBe(201);

    await signIn(page, accounts.friend.email, "/settings");
    await expect(review).toBeChecked();
    await review.click();
    await expect(review).not.toBeChecked();
    await page.reload();
    await expect(review).not.toBeChecked();
  } finally {
    await Promise.all([context.close(), sender.close()]);
  }
});
