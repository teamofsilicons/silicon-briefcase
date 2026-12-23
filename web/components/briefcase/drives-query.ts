import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import type { Drive } from "@/lib/briefcase/types";

export function drivesQuery(accountUuid: string) {
  return queryOptions({
    queryKey: ["drives", accountUuid],
    queryFn: () => api.get<{ items: Drive[] }>("/v1/drives"),
  });
}
