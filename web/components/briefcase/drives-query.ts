import { usePathname, useSearchParams } from "next/navigation";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { openSilicon } from "@/lib/briefcase/directory";
import { api } from "@/lib/client/api";
import type { Account, Drive } from "@/lib/briefcase/types";

export function drivesQuery(accountUuid: string) {
  return queryOptions({
    queryKey: ["drives", accountUuid],
    queryFn: async ({ client }) => {
      const { items } = await api.get<{ items: Drive[] }>("/v1/drives");
      // As lib/server/drives.ts: a Silicon the service knows only by its ID is looked up for its name and photo.
      return { items: await Promise.all(items.map(async drive => {
        if (drive.relation !== "custodial" || (drive.owner.display_name && drive.owner.pfp_url)) return drive;
        const profile = await client.fetchQuery({
          queryKey: ["silicon-profile", accountUuid, drive.owner.uuid], staleTime: 5 * 60_000, retry: false,
          queryFn: () => api.get<Account>("/v1/recipients/resolve", { query: { id: drive.owner.uuid } }),
        }).catch(() => null);
        return profile ? { ...drive, owner: { ...drive.owner, display_name: profile.display_name ?? drive.owner.display_name, pfp_url: profile.pfp_url ?? drive.owner.pfp_url } } : drive;
      })) };
    },
  });
}

/** The Silicons this account looks after, and the one whose Briefcase is open, if any. The shell seeds the drives. */
export function useSilicons(accountUuid: string, initialData?: { items: Drive[] }) {
  const pathname = usePathname();
  const drive = useSearchParams().get("drive");
  const drives = useQuery({ ...drivesQuery(accountUuid), enabled: !!accountUuid, initialData });
  return {
    silicons: drives.data?.items.filter(item => item.relation === "custodial") ?? [],
    open: openSilicon(drives.data?.items, pathname, drive),
  };
}
