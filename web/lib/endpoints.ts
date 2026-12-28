/**
 * Every teamofsilicons.com address this site uses, in one place. Pages live on <app>.teamofsilicons.com, and each app's
 * own service on backend.<app>.teamofsilicons.com.
 *
 * The first three are defaults: lib/server/env.ts reads the ones in use when the server starts (SILICON_*_URL), so one
 * build serves any deployment. The rest are links a Carbon opens.
 */
export const BRIEFCASE_BACKEND_URL = "https://backend.briefcase.teamofsilicons.com";
export const BRIEFCASE_URL = "https://briefcase.teamofsilicons.com";
export const ACCOUNTS_BACKEND_URL = "https://backend.accounts.teamofsilicons.com";

/** The pages of the Silicon Accounts at ACCOUNTS_BACKEND_URL. Another Accounts names its own (lib/server/accounts-pages.ts). */
export const ACCOUNTS_URL = "https://accounts.teamofsilicons.com";
export const APPS_URL = "https://apps.teamofsilicons.com";
export const CONTACTS_URL = "https://contacts.teamofsilicons.com";
export const DOCS_URL = "https://docs.briefcase.teamofsilicons.com";
/** Serves profile photos. */
export const IRIS_URL = "https://iris.teamofsilicons.com";
export const ORGANIZATIONS_URL = "https://organizations.teamofsilicons.com";
