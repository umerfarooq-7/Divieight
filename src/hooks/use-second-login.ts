import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loadAccountForPage } from "@/lib/buyer";

/**
 * Whether the signed-in person is the second one on the Buyer Account, with a login of their own. They do the same steps as the account holder, without the
 * account's payment. `lifestyleDone`: the lifestyle answers belong to the account, so once either person has given them they are done for both.
 */
export function useSecondLogin(): { second: boolean; lifestyleDone: boolean } {
  const { user } = useAuth();
  const { data } = useQuery({ queryKey: ["account-for-page", user?.id], enabled: !!user, retry: false, staleTime: 60_000, queryFn: () => loadAccountForPage(user!.id) });
  return { second: Boolean(data?.coBuyer), lifestyleDone: Boolean(data?.target_zip_codes?.length) };
}
