// Time travel: the stage can show the engine as it was at any event of the latest request.
import { useEffect, useMemo, useState } from "react";
import { replayMarker } from "../components/Timeline";
import { replayFrame, type Recording } from "../feed";

export function useReplay(recording: Recording | null, flashMs: number) {
  const [index, setIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const request = recording?.request;
  useEffect(() => {
    setIndex(null);
    setPlaying(false);
  }, [request]);
  const replay = useMemo(
    () =>
      recording && index !== null
        ? { feed: replayFrame(recording, index, flashMs / 6), marker: replayMarker(recording, index) }
        : null,
    [recording, index, flashMs],
  );
  return { replay, index, setIndex, playing, setPlaying };
}
