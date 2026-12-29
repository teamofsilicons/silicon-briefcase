"use client";

/**
 * The other accounts signed in to Briefcase on this browser, for Organizations: choosing an account is choosing which
 * organization you work in.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar } from "@teamofsilicons/silicon-ui/avatar";
import { Button } from "@teamofsilicons/silicon-ui/button";
import { Row, Section } from "@/components/foundation/page/rows";
import { accountLine } from "@/components/foundation/shell/profile-menu";
import { SignInEnded, switchAccount, useSignedInAccounts } from "@/lib/client/accounts";
import { notify, notifyError } from "@/lib/notify";

export function SignedInAccounts() {
  const { accounts } = useSignedInAccounts();
  const cache = useQueryClient();
  const [switching, setSwitching] = useState<string | null>(null);
  async function choose(uuid: string) {
    setSwitching(uuid);
    try {
      await switchAccount(uuid);
    } catch (error) {
      setSwitching(null);
      if (error instanceof SignInEnded) {
        notify.error(error.message);
        void cache.invalidateQueries({ queryKey: ["signed-in-accounts"] });
      } else notifyError(error, "Couldn’t switch accounts");
    }
  }
  // The account in use is in the sidebar; here it would be a row with nothing to do.
  const others = accounts.filter(account => !account.current);
  if (!others.length) return null;
  return (
    <Section id="your-accounts" title="Your other accounts">
      {others.map(account => (
        <Row key={account.uuid} lead={<Avatar name={account.display_name} src={account.pfp_url ?? undefined} size="sm" aria-hidden="true" />} title={account.display_name} detail={accountLine(account)}>
          <Button size="sm" variant="secondary" loading={switching === account.uuid} disabled={!!switching} aria-label={`Switch to ${account.display_name}`} onClick={() => void choose(account.uuid)}>Switch</Button>
        </Row>
      ))}
    </Section>
  );
}
