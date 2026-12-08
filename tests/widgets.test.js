import test from "node:test";
import assert from "node:assert/strict";
import { weatherCondition, pomodoroReducer, initialPomodoro, POMODORO_MODES } from "../src/widgets.js";

test("weatherCondition maps code 0 by day/night, 63, 95, and unknown codes", () => {
  assert.equal(weatherCondition(0, true), "Cerah");
  assert.equal(weatherCondition(0, false), "Malam cerah");
  assert.equal(weatherCondition(63, true), "Hujan");
  assert.equal(weatherCondition(95, true), "Badai petir");
  assert.equal(weatherCondition(999, true), "Kondisi tidak diketahui");
});

test("pomodoro reducer starts, ticks to finish, and resets", () => {
  const started = pomodoroReducer(initialPomodoro(POMODORO_MODES[0]), { type: "toggle", now: 1000 });
  assert.equal(started.running, true);
  assert.equal(started.deadline, 1000 + 25 * 60 * 1000);

  const finished = pomodoroReducer(started, { type: "tick", now: started.deadline });
  assert.equal(finished.remaining, 0);
  assert.equal(finished.running, false);
  assert.equal(finished.finished, true);

  const reset = pomodoroReducer(finished, { type: "reset" });
  assert.deepEqual(reset, initialPomodoro(POMODORO_MODES[0]));
});
