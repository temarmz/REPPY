import XCTest
#if canImport(ReppyCore)
@testable import ReppyCore
#else
@testable import REPPY
#endif

final class WorkoutExecutionTests: XCTestCase {
    func testPlannedAndActualStartLabelsUseDifferentClocks() throws {
        let data = try TestFixtures.load()
        var assignment = try XCTUnwrap(data.assignments.first)
        var session = try XCTUnwrap(data.sessions.first)
        assignment.format = .inPerson
        assignment.scheduled_for = "2035-05-17"
        assignment.scheduled_time = "18:15:00"
        let start = ReppyDate.fromDay("2035-05-18").addingTimeInterval((9 * 60 + 5) * 60)
        session.started_at = ReppyDate.timestamp(start)
        session.completed_at = ReppyDate.timestamp(start.addingTimeInterval(3600))
        XCTAssertEqual(assignment.plannedStartLabel, "Начало по плану · 17 мая · 18:15")
        XCTAssertEqual(session.actualStartLabel, "Фактическое начало · 18 мая · 09:05")
        assignment.format = .online
        XCTAssertEqual(assignment.plannedStartLabel, "По плану · 17 мая · Онлайн")
        session.started_at = "invalid"
        XCTAssertEqual(session.actualStartLabel, "Фактическое начало · —")
    }

    func testWebWorkoutWithoutCreationTimestamp() throws {
        let data = try TestFixtures.load()
        var session = try XCTUnwrap(data.sessions.first)
        session.completed_at = nil
        session.workout_snapshot.createdAt = nil
        var assignment = try XCTUnwrap(data.assignments.first { $0.id == session.assignment_id })
        assignment.workout_snapshot = session.workout_snapshot
        let decoder = JSONDecoder()
        let encoder = JSONEncoder()
        let opened = try decoder.decode(WorkoutSession.self, from: encoder.encode(session))
        let scheduled = try decoder.decode(Assignment.self, from: encoder.encode(assignment))
        XCTAssertNil(opened.workout_snapshot.createdAt)
        XCTAssertEqual(opened.workout_snapshot, scheduled.workout_snapshot)
        XCTAssertEqual(opened.workout_snapshot.exercises, session.workout_snapshot.exercises)
        XCTAssertNotNil(opened.workout_snapshot.repeated().createdAt)
    }

    func testCorrectedSetFeedsProgressAndRepeatFromSameSession() throws {
        var data = try TestFixtures.load()
        let session = try XCTUnwrap(data.sessions.first { $0.completed_at != nil })
        let assignment = try XCTUnwrap(data.assignments.first { $0.id == session.assignment_id })
        let exercise = try XCTUnwrap(session.workout_snapshot.exercises.first)
        let index = try XCTUnwrap(data.results.firstIndex {
            $0.session_id == session.id && $0.exercise_instance_id == exercise.id && $0.set_number == 1
        })
        WorkoutExecution.setActualAmount(37, result: &data.results[index], editingHistory: true)
        if exercise.loadMode == .external { data.results[index].actual_weight = 155 }
        func point() -> ProgressPoint? {
            ExerciseProgress.collect(data: data, relationshipID: assignment.relationship_id)
                .first { $0.id == exercise.progressKey }?.points.first { $0.id == session.id }
        }
        XCTAssertEqual(point()?.bestSet?.actual_reps, 37)
        let plan = WorkoutExecution.planFromActual(sessionID: session.id, workout: session.workout_snapshot, results: data.results)
        XCTAssertEqual(plan.exercises.first?.plannedSets.first?.targetReps, 37)
        WorkoutExecution.setActualAmount(0, result: &data.results[index], editingHistory: true)
        XCTAssertFalse(point()?.results.contains { $0.exercise_instance_id == exercise.id && $0.set_number == 1 } ?? false)
    }

    func testHistoryCorrectionKeepsPositiveFactsAndAddedSets() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        var results = WorkoutExecution.initialResults(sessionID: "history", workout: workout)
        for amount in [12, 45, 0, 8] {
            WorkoutExecution.setActualAmount(Double(amount), result: &results[0], editingHistory: true)
            XCTAssertEqual(results[0].completed, amount > 0)
        }
        var edited = workout
        edited.exercises[0].plannedSets.append(SetPlan(targetReps: 7, targetWeight: 12))
        let snapshot = WorkoutExecution.reconcile(sessionID: "history", previous: workout, proposed: edited, results: results, editingHistory: true)
        XCTAssertTrue(snapshot.results[workout.exercises[0].plannedSets.count].completed)
        let repeatPlan = WorkoutExecution.planFromActual(sessionID: "history", workout: edited, results: snapshot.results)
        XCTAssertEqual(repeatPlan.exercises[0].plannedSets.first?.targetReps, 8)
        WorkoutExecution.setActualAmount(9, result: &results[0], editingHistory: false)
        XCTAssertFalse(results[0].completed)
    }

    func testZeroAmountWithWeightCanBeSavedButNeverCountsAsProgress() throws {
        var data = try TestFixtures.load()
        var session = try XCTUnwrap(data.sessions.first { $0.completed_at != nil })
        let assignment = try XCTUnwrap(data.assignments.first { $0.id == session.assignment_id })
        var exercise = try XCTUnwrap(session.workout_snapshot.exercises.first)
        exercise.loadMode = .external
        exercise.plannedSets = [SetPlan(), SetPlan(targetReps: 0, targetWeight: 75.5)]
        for measure in MeasureType.allCases {
            exercise.measureType = measure
            session.workout_snapshot.exercises = [exercise]
            let workout = session.workout_snapshot
            XCTAssertNil(ReppyValidation.workout(workout))
            data.sessions = [session]
            data.results = WorkoutExecution.initialResults(sessionID: session.id, workout: workout)
            XCTAssertEqual(data.results.map(\.actual_weight), [0, 75.5])
            XCTAssertTrue(WorkoutExecution.validate(sessionID: session.id, workout: workout, results: data.results))
            XCTAssertTrue(ExerciseProgress.collect(data: data, relationshipID: assignment.relationship_id).isEmpty)
            data.results[1].completed = true
            XCTAssertFalse(WorkoutExecution.validate(sessionID: session.id, workout: workout, results: data.results))
            data.results[1].actual_reps = 20
            XCTAssertTrue(WorkoutExecution.validate(sessionID: session.id, workout: workout, results: data.results))
            XCTAssertEqual(ExerciseProgress.collect(data: data, relationshipID: assignment.relationship_id).first?.points.first?.results, [data.results[1]])
        }
    }
    private struct Transition: Decodable {
        var name: String; var sessionID: String; var previous: Workout; var proposed: Workout
        var results: [SetResult]; var expectedWorkout: Workout; var expectedResults: [SetResult]; var expectedRepeatPlan: Workout
    }
    func testStructuralEditsMatchTheWebReducerIncludingCompletedWork() throws {
        let cases = try TestFixtures.load([Transition].self, name: "ExecutionContract")
        XCTAssertEqual(cases.count, 8)
        for test in cases {
            let next = WorkoutExecution.reconcile(sessionID: test.sessionID, previous: test.previous, proposed: test.proposed, results: test.results)
            var expected = test.expectedWorkout
            // The server revision is the native editing guard. Web's client-only
            // updatedAt timestamp is not part of the structural comparison.
            expected.updatedAt = test.proposed.updatedAt
            XCTAssertEqual(next.workout, expected, test.name)
            XCTAssertEqual(next.results, test.expectedResults, test.name)
            XCTAssertTrue(WorkoutExecution.validate(sessionID: test.sessionID, workout: next.workout, results: next.results), test.name)
        }
    }
    func testRepeatPlanMatchesWebActualResultsAndDoesNotChangeItsSource() throws {
        let cases = try TestFixtures.load([Transition].self, name: "ExecutionContract")
        for test in cases {
            let plan = WorkoutExecution.planFromActual(sessionID: test.sessionID, workout: test.previous, results: test.results)
            XCTAssertEqual(plan, test.expectedRepeatPlan, test.name)
            let repeatPlan = plan.repeated()
            XCTAssertNotEqual(plan.id, repeatPlan.id)
            XCTAssertEqual(plan.exercises.map { $0.plannedSets }, repeatPlan.exercises.map { $0.plannedSets })
        }
    }
    func testNewExerciseAndRemovingLastSetLeaveNoRowsOnReopenOrRepeat() throws {
        let definition = try XCTUnwrap(TestFixtures.load().definitions.first)
        let exercise = WorkoutExercise(definition: definition)
        XCTAssertTrue(exercise.plannedSets.isEmpty)
        var empty = Workout(name: "План")
        empty.exercises = [exercise]
        XCTAssertNil(ReppyValidation.workout(empty))
        XCTAssertTrue(WorkoutExecution.initialResults(sessionID: "session", workout: empty).isEmpty)
        var filled = empty
        filled.exercises[0].plannedSets = [SetPlan(targetReps: 5, targetWeight: 10)]
        var results = WorkoutExecution.initialResults(sessionID: "session", workout: filled)
        results[0].completed = true
        for history in [true, false] {
            let removed = WorkoutExecution.reconcile(sessionID: "session", previous: filled, proposed: empty, results: results, editingHistory: history)
            let reopened = try JSONDecoder().decode(ExecutionSnapshot.self, from: JSONEncoder().encode(removed))
            XCTAssertEqual(reopened.workout, empty)
            XCTAssertTrue(reopened.results.isEmpty)
            XCTAssertTrue(WorkoutExecution.validate(sessionID: "session", workout: reopened.workout, results: reopened.results))
            XCTAssertFalse(WorkoutExecution.validate(sessionID: "session", workout: empty, results: results))
            XCTAssertEqual(WorkoutExecution.planFromActual(sessionID: "session", workout: reopened.workout, results: reopened.results).repeated().exercises.first?.plannedSets, [])
        }
    }
    func testResultValidationRejectsDuplicatesWrongSessionAndMissingSets() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        let valid = WorkoutExecution.initialResults(sessionID: "session", workout: workout)
        XCTAssertTrue(WorkoutExecution.validate(sessionID: "session", workout: workout, results: valid))
        var duplicate = valid; duplicate[1] = duplicate[0]
        XCTAssertFalse(WorkoutExecution.validate(sessionID: "session", workout: workout, results: duplicate))
        XCTAssertFalse(WorkoutExecution.validate(sessionID: "another-session", workout: workout, results: valid))
        XCTAssertFalse(WorkoutExecution.validate(sessionID: "session", workout: workout, results: Array(valid.dropLast())))
    }
    func testResultsFromAnotherSessionCannotLeakIntoThePlan() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        var foreign = WorkoutExecution.initialResults(sessionID: "foreign", workout: workout)
        foreign[0].completed = true; foreign[0].actual_weight = 999
        let plan = WorkoutExecution.planFromActual(sessionID: "session", workout: workout, results: foreign)
        XCTAssertEqual(plan, workout)
        let next = WorkoutExecution.reconcile(sessionID: "session", previous: workout, proposed: workout, results: foreign)
        XCTAssertTrue(next.results.allSatisfy { $0.session_id == "session" && !$0.completed })
    }
}


extension WorkoutExecutionTests {
    func testCoachNotesAndStudentSetsMergeInBothDirections() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        let base = ExecutionSnapshot(workout: workout, results: WorkoutExecution.initialResults(sessionID: "session", workout: workout))
        var coach = base; coach.workout.exercises[0].coachNote = "Keep your back straight"
        var student = base; student.results[0].completed = true; student.results[1].completed = true
        for (local, remote) in [(coach, student), (student, coach)] {
            let merged = try XCTUnwrap(WorkoutExecution.merge(base: base, local: local, remote: remote))
            XCTAssertEqual(merged.workout.exercises[0].coachNote, coach.workout.exercises[0].coachNote)
            XCTAssertTrue(merged.results[0].completed); XCTAssertTrue(merged.results[1].completed)
        }
    }
    func testIndependentEditsCanShareTheLastEditTimestamp() throws {
        var workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        workout.updatedAt = "2026-11-05T10:00:00Z"
        let base = ExecutionSnapshot(workout: workout, results: [])
        var local = base; local.workout.name = "Renamed"; local.workout.updatedAt = "2026-11-05T10:01:00Z"
        var remote = base; remote.workout.exercises[0].coachNote = "Remote"; remote.workout.updatedAt = "2026-11-05T10:02:00Z"
        let merged = try XCTUnwrap(WorkoutExecution.merge(base: base, local: local, remote: remote))
        XCTAssertEqual(merged.workout.name, "Renamed")
        XCTAssertEqual(merged.workout.exercises[0].coachNote, "Remote")
        XCTAssertEqual(merged.workout.updatedAt, remote.workout.updatedAt)
    }
    func testConflictingResultEditsRequireRecovery() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        let base = ExecutionSnapshot(workout: workout, results: WorkoutExecution.initialResults(sessionID: "session", workout: workout))
        var local = base; local.results[0].actual_weight += 10
        var remote = base; remote.results[0].actual_weight += 20
        XCTAssertNil(WorkoutExecution.merge(base: base, local: local, remote: remote))
    }
    func testDeletingAnExerciseCannotDiscardConcurrentEdits() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        let base = ExecutionSnapshot(workout: workout, results: WorkoutExecution.initialResults(sessionID: "session", workout: workout))
        var local = base; local.workout.exercises.removeFirst()
        var remote = base; remote.workout.exercises[0].coachNote = "Remote instruction"
        XCTAssertNil(WorkoutExecution.merge(base: base, local: local, remote: remote))
    }
    func testEditsQueuedDuringSavingKeepMergedRemoteValues() throws {
        let workout = try XCTUnwrap(TestFixtures.load().assignments.first).workout_snapshot
        let sent = ExecutionSnapshot(workout: workout, results: WorkoutExecution.initialResults(sessionID: "session", workout: workout))
        var pending = sent; pending.results[1].completed = true
        var acknowledged = sent; acknowledged.workout.exercises[0].coachNote = "Remote instruction"; acknowledged.results[0].completed = true
        let merged = try XCTUnwrap(WorkoutExecution.merge(base: sent, local: pending, remote: acknowledged))
        XCTAssertEqual(merged.workout.exercises[0].coachNote, "Remote instruction")
        XCTAssertTrue(merged.results[0].completed); XCTAssertTrue(merged.results[1].completed)
    }
}
