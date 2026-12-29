/** notFound() inside the workspace (an item that does not exist, or is not shared with you): said inside the shell. */
import search from "@/components/briefcase/art/search.webp";
import { ButtonLink } from "@/components/foundation/button-link";
import { Start } from "@/components/foundation/page/start";
import { appConfig } from "@/lib/app.config";

export default function WorkspaceNotFound() {
  return (
    <Start as="page" image={search} title="We can’t find this" description="It may be deleted, or not shared with you. Ask the person who sent you the link.">
      <ButtonLink href={appConfig.home} size="sm">Go to My Files</ButtonLink>
    </Start>
  );
}
