// The playground's two editors, and share links (see share.ts): a link carries both editors and the statements
// that changed the database; opening one replays them on a fresh database, then fills in the editors.
import { useCallback, useEffect, useState } from "react";
import type { Mode } from "../components/TopBar";
import { EXAMPLES } from "../examples";
import { plural } from "../learn/outcome";
import { SECOND_SESSION_SQL } from "../learn/PlayPanel";
import { MAX_LINK, clearShared, readShared, shareLink, type SharedState } from "../share";
import type { useSession } from "../useSession";
import type { Notify } from "./useToasts";

interface Options {
  session: ReturnType<typeof useSession>;
  setMode: (mode: Mode) => void;
  notify: Notify;
}

export function usePlayground({ session, setMode, notify }: Options) {
  const { start, replay, setup } = session;
  const [sql, setSql] = useState(EXAMPLES[0]!.sql);
  const [sqlB, setSqlB] = useState(SECOND_SESSION_SQL);
  const [two, setTwo] = useState(false);

  /** Open a shared link: replay its statements on this fresh database, then fill in the playground. */
  const openShared = useCallback(
    async (shared: SharedState) => {
      const failed = await replay(shared.setup);
      setSql(shared.sql);
      setSqlB(shared.sqlB);
      setTwo(shared.two);
      setMode("play");
      notify({
        title: "Opened a shared query",
        body: shared.setup.length
          ? `${shared.setup.length - failed} of ${shared.setup.length} setup statements ran on your own fresh database. Press Run when ready.`
          : "On your own fresh database. Press Run when ready.",
      });
    },
    [replay, setMode, notify],
  );

  // Opening the page: a share link starts a fresh database, so its setup replays onto exactly what the sharer
  // started from; otherwise the tab's own session resumes (or a new one starts).
  useEffect(() => {
    void (async () => {
      const shared = await readShared();
      if (!shared) {
        await start(false);
        return;
      }
      clearShared();
      await start(true);
      await openShared(shared);
    })();
  }, [start, openShared]);

  const share = useCallback(async () => {
    const log = setup.current;
    let body: string;
    try {
      const link = await shareLink({ sql, sqlB, two, setup: log.statements });
      if (link.length > MAX_LINK) {
        body = "This database has changed too much to fit in a link. Share the query alone from a fresh session.";
      } else {
        await navigator.clipboard.writeText(link);
        body = log.full
          ? "Copied. Only your first changes fit; the database it opens may differ."
          : `Copied. It opens this query on a fresh database${log.statements.length ? ` after replaying your ${plural(log.statements.length, "change")}` : ""}.`;
      }
    } catch {
      body = "The link could not be copied. Your browser may block clipboard access here.";
    }
    notify({ title: "Share link", body });
  }, [sql, sqlB, two, setup, notify]);

  return { sql, setSql, sqlB, setSqlB, two, setTwo, share };
}
