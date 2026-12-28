import { useId, type ReactNode } from "react";
import type { StaticImageData } from "next/image";
import styles from "./start.module.css";

export interface StartProps {
  image: StaticImageData;
  title: string;
  description: ReactNode;
  /** One quiet line under the button, for whoever can't use it yet. */
  note?: ReactNode;
  /** The one thing to do, when there is one. */
  children?: ReactNode;
  /** "empty": a list with nothing in it, so a smaller picture. "page": it is the whole page, so its title is the h1. */
  as?: "start" | "empty" | "page";
  /** It replaces what was loading, so say it aloud. */
  alert?: boolean;
}

/**
 * A page with nothing on it yet, or that can't open: a picture, what it is, and what to do about it, in the middle. The
 * pictures are one set (components/briefcase/art/scene.py) and only decorate: the words say it all.
 */
export function Start({ image, title, description, note, children, as = "start", alert }: StartProps) {
  const id = useId();
  const Heading = as === "page" ? "h1" : "h2";
  return (
    <section className={styles.start} data-as={as} role={alert ? "alert" : undefined} aria-labelledby={id}>
      {/* eslint-disable-next-line @next/next/no-img-element -- images are served as they are (next.config.ts) */}
      <img src={image.src} width={image.width} height={image.height} alt="" className={styles.image} />
      <Heading id={id} className={styles.title}>{title}</Heading>
      <div className={styles.description}>{description}</div>
      {children ? <div className={styles.action}>{children}</div> : null}
      {note ? <p className={styles.note}>{note}</p> : null}
    </section>
  );
}
