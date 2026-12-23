// Keeps a classroom in step with this page: a teacher's students see which lesson step the teacher is on, a
// student following in lockstep moves with the teacher, and a join link (?class=CODE) follows its class.
import { useEffect } from "react";
import { STATIC } from "../api";
import type { Mode } from "../components/TopBar";
import { LESSONS } from "../learn/lessons";
import type { useClassroom } from "../useClassroom";

interface Sync {
  classroom: ReturnType<typeof useClassroom>;
  mode: Mode;
  setMode: (mode: Mode) => void;
  /** The lesson and step this page shows, and how to open another. */
  lesson: string | null;
  step: number;
  open: (lesson: string | null, step?: number) => void;
  /** Bring the lesson panel into view (on a phone, one pane shows at a time). */
  showLesson: () => void;
}

export function useClassroomSync({ classroom, mode, setMode, lesson, step, open, showLesson }: Sync) {
  const { publishLesson, follow } = classroom;
  const teaching = classroom.room?.role === "teacher";
  useEffect(() => {
    if (teaching) void publishLesson(mode === "learn" && lesson ? { id: lesson, step } : null);
  }, [teaching, mode, lesson, step, publishLesson]);

  const following = classroom.room?.role === "student" ? classroom.room : null;
  const teacherLesson = following?.lockstep && following.lesson ? following.lesson : null;
  useEffect(() => {
    if (!teacherLesson || !LESSONS.some((l) => l.id === teacherLesson.id)) return;
    setMode("learn");
    open(teacherLesson.id, teacherLesson.step);
    showLesson();
  }, [teacherLesson?.id, teacherLesson?.step, open]); // eslint-disable-line react-hooks/exhaustive-deps -- the step, not the object

  // Once, on load; the parameter is then removed from the address.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("class");
    if (!code) return;
    params.delete("class");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    if (!STATIC && /^[A-Za-z0-9]{6}$/.test(code)) follow(code); // classrooms live on the API server
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on load
  }, []);
}
