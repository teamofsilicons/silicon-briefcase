import type { FilePerson } from "@/lib/briefcase/file-identity";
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
