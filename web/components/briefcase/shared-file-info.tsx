import { viewerAccess, type FilePerson } from "@/lib/briefcase/file-identity";
import { date, type Entry } from "@/lib/briefcase/types";
import { PersonLabel } from "./person-label";
import styles from "./files.module.css";

export function FilePeople({ people }: { people: FilePerson[] }) {
  return (
    <span className={styles.filePeople}>
      {people.map(({ account, role }) => (
        <PersonLabel key={account.uuid} person={{ ...account, id: account.id ?? account.uuid }} note={role} />
      ))}
    </span>
  );
}

export function SharedFileInfo({ entry, people }: { entry: Entry; people: FilePerson[] }) {
  const parent = entry.path.split("/").slice(0, -1).join(" / ");
  return (
    <span className={styles.sharedInfo}>
      {entry.self_destruct_at ? <span>Deletes {date(entry.self_destruct_at)}</span> : null}
      <span>{viewerAccess(entry)}{parent ? ` · ${parent}` : ""}</span>
      <FilePeople people={people} />
    </span>
  );
}
