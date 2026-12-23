import XCTest

final class ScreenAuditTests: XCTestCase {
    @MainActor func testCatalogCollisionOffersOnlyPersonalExercise() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "new-editor",
                                   "--audit-catalog-collision", "--audit-namespace", UUID().uuidString]
            app.launch()
            let picker = app.buttons["Добавить упражнение"]
            XCTAssertTrue(picker.waitForExistence(timeout: 12)); picker.tap()
            let add = app.buttons.matching(identifier: "Добавить Пуловер")
            XCTAssertTrue(add.firstMatch.waitForExistence(timeout: 5))
            XCTAssertEqual(add.count, 1)
            add.firstMatch.tap()
            XCTAssertTrue(app.buttons["Изменить «Пуловер»"].firstMatch.exists)
            capture(app, "catalog-personal-" + theme)
            app.buttons["Готово"].firstMatch.tap()
            XCTAssertTrue(app.staticTexts["Пуловер"].firstMatch.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Блок")).firstMatch.exists)
            app.terminate()
        }
    }

    @MainActor func testLibraryPrefillAndEquipmentError() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "library", "--audit-namespace", UUID().uuidString]
            app.launch()
            let search = app.textFields["Поиск"]
            XCTAssertTrue(search.waitForExistence(timeout: 12))
            let muscle = app.buttons["Мышечная группа"].firstMatch
            muscle.tap()
            app.buttons["Спина"].firstMatch.tap()
            search.tap(); search.typeText("Проверка поиска")
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            app.buttons["Создать упражнение"].firstMatch.tap()
            let name = app.textFields["Название"], equipment = app.textFields["Оборудование"]
            XCTAssertTrue(name.waitForExistence(timeout: 5))
            XCTAssertEqual(name.value as? String, "Проверка поиска")
            XCTAssertTrue(app.staticTexts["Спина"].exists)
            XCTAssertTrue(app.buttons["Сохранить"].firstMatch.isEnabled)
            capture(app, "library-seed-" + theme)
            equipment.tap(); equipment.typeText("А")
            let error = app.staticTexts["Укажи оборудование длиной от 2 до 100 символов или оставь поле пустым."]
            XCTAssertTrue(error.waitForExistence(timeout: 4))
            XCTAssertGreaterThan(error.frame.minY, equipment.frame.maxY)
            XCTAssertLessThan(error.frame.maxY, app.staticTexts["Нагрузка"].firstMatch.frame.minY)
            XCTAssertFalse(app.buttons["Сохранить"].firstMatch.isEnabled)
            capture(app, "library-equipment-" + theme)
            XCTAssertLessThan(error.frame.maxY, app.buttons["dismiss-keyboard"].firstMatch.frame.minY)
            equipment.typeText("б")
            XCTAssertFalse(error.exists)
            app.terminate()
            app.launch()
            XCTAssertTrue(search.waitForExistence(timeout: 12))
            search.tap(); search.typeText("Другое упражнение")
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            let create = app.buttons["Создать упражнение"].firstMatch
            create.tap()
            let resume = app.buttons["Продолжить черновик"]
            XCTAssertTrue(resume.waitForExistence(timeout: 5))
            capture(app, "library-draft-choice-" + theme)
            app.buttons["Отмена"].firstMatch.tap()
            XCTAssertTrue(create.waitForExistence(timeout: 5)); create.tap()
            XCTAssertTrue(resume.waitForExistence(timeout: 5))
            if theme == "light" {
                resume.tap()
                XCTAssertEqual(name.value as? String, "Проверка поиска")
                XCTAssertEqual(equipment.value as? String, "Аб")
            } else {
                app.buttons["Начать с поиска"].tap()
                XCTAssertEqual(name.value as? String, "Другое упражнение")
                XCTAssertFalse(app.buttons["Сохранить"].firstMatch.isEnabled)
                XCTAssertFalse(app.staticTexts["Спина"].exists)
            }
            app.terminate()
        }
    }

    @MainActor func testRecoveryBannerReadsAndCloses() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "error", "--audit-namespace", UUID().uuidString]
            app.launch()
            let check = app.buttons["Сверить данные"].firstMatch
            XCTAssertTrue(check.waitForExistence(timeout: 15))
            let add = app.buttons["Назначить тренировку"].firstMatch
            XCTAssertTrue(add.isHittable)
            XCTAssertLessThan(check.frame.maxY, add.frame.minY)
            capture(app, "recovery-" + theme)
            if theme == "light" { check.tap() } else { app.buttons["Закрыть сообщение"].firstMatch.tap() }
            XCTAssertTrue(check.waitForNonExistence(timeout: 4))
            XCTAssertTrue(add.isHittable)
            app.terminate()
        }
    }

    @MainActor func testOpenWebSessionWithOlderLocalRevision() {
        for kind in ["same", "changed"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "--audit-screen", "active", "--audit-namespace", UUID().uuidString]
            app.launchEnvironment["REPPY_AUDIT_WEB_DRAFT"] = kind
            app.launch()
            defer { app.terminate() }
            XCTAssertTrue(app.buttons["Добавить подход"].firstMatch.waitForExistence(timeout: 12))
            let resolve = app.buttons["Загрузить актуальную тренировку"]
            if kind == "changed" {
                XCTAssertTrue(resolve.waitForExistence(timeout: 3))
                resolve.tap()
                app.buttons["Загрузить данные сервера"].firstMatch.tap()
                XCTAssertTrue(resolve.waitForNonExistence(timeout: 5))
            }
            XCTAssertFalse(resolve.exists)
            XCTAssertFalse(app.buttons["Загрузить актуальные данные"].exists)
            XCTAssertTrue(app.staticTexts["Сохранено"].firstMatch.waitForExistence(timeout: 3))
        }
    }

    @MainActor func testAddedSetAndFocusedFields() {
        for (role, route, theme) in [("student", "active", "dark"), ("trainer", "editor", "light"),
                                     ("trainer", "active", "light"), ("student", "structure", "light"),
                                     ("trainer", "result", "dark")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", route, "--audit-namespace", UUID().uuidString]
            app.launch()
            defer { app.terminate() }
            if route == "result" {
                let edit = app.buttons["Исправить результат"]
                for _ in 0..<8 { if edit.isHittable { break }; app.swipeUp(velocity: .slow) }
                XCTAssertTrue(edit.waitForExistence(timeout: 8))
                edit.tap()
            }
            let add = app.buttons.matching(NSPredicate(format: "label == %@", "Добавить подход")).firstMatch
            XCTAssertTrue(add.waitForExistence(timeout: 12))
            for _ in 0..<12 {
                if add.isHittable && add.frame.maxY < app.frame.maxY - 56 { break }
                app.swipeUp(velocity: .slow)
            }
            XCTAssertTrue(add.isHittable)
            let plan = route == "editor" || route == "structure"
            let prefix = plan ? "Вес подхода " : "Фактический вес подхода "
            let weights = app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", prefix))
            let count = weights.allElementsBoundByIndex.filter { $0.frame.minY < add.frame.minY }.count
            XCTAssertGreaterThan(count, 0)
            add.tap()
            let name = "sets-" + role + "-" + route
            let reps = app.textFields[plan ? "Подход \(count + 1), повторы" : "Фактически, повторы, подход \(count + 1)"].firstMatch
            let weight = app.textFields[prefix + "\(count + 1), кг"].firstMatch
            XCTAssertTrue(reps.waitForExistence(timeout: 5))
            XCTAssertTrue(weight.exists)
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            let tabs = app.tabBars.firstMatch
            let bottom = tabs.exists && tabs.isHittable ? tabs.frame.minY : app.frame.maxY
            capture(app, name + "-added")
            for field in [reps, weight] {
                XCTAssertGreaterThanOrEqual(field.frame.minY, app.navigationBars.allElementsBoundByIndex.last?.frame.maxY ?? 0)
                XCTAssertLessThanOrEqual(field.frame.maxY, bottom)
                XCTAssertTrue(field.isHittable)
            }
            for (field, suffix) in [(reps, "reps"), (weight, "weight")] {
                let center = CGVector(dx: field.frame.midX, dy: field.frame.midY)
                app.coordinate(withNormalizedOffset: .zero).withOffset(center).tap()
                field.typeText(suffix == "reps" ? "9" : "75,5")
                let toolbar = app.buttons["dismiss-keyboard"].firstMatch
                let keyboard = app.keyboards.firstMatch
                XCTAssertTrue(keyboard.keys["1"].waitForExistence(timeout: 5))
                XCTAssertTrue(toolbar.waitForExistence(timeout: 5))
                capture(app, name + "-" + suffix)
                XCTAssertTrue(field.isHittable)
                XCTAssertLessThanOrEqual(field.frame.maxY, toolbar.frame.minY - 12, name + " " + suffix)
                XCTAssertGreaterThanOrEqual(field.frame.minY, app.navigationBars.allElementsBoundByIndex.last?.frame.maxY ?? 0)
                XCTAssertEqual(field.value as? String, suffix == "reps" ? "9" : "75,5")
            }
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            XCTAssertEqual(reps.value as? String, "9")
            XCTAssertEqual(weight.value as? String, "75,5")
        }
    }

    @MainActor func testDefinitionRulesAndDraftParity() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "definition", "--audit-namespace", UUID().uuidString]
            app.launch()
            let name = app.textFields["Название"], equipment = app.textFields["Оборудование"]
            let save = app.buttons["Сохранить"].firstMatch
            XCTAssertTrue(name.waitForExistence(timeout: 15))
            name.tap(); name.typeText("Я")
            XCTAssertFalse(save.isEnabled)
            name.typeText(XCUIKeyboardKey.delete.rawValue + "Тяга полотенца для проверки")
            equipment.tap(); equipment.typeText("Полотенце")
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            let groups = app.buttons["Мышечные группы"]
            for _ in 0..<6 { if groups.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(groups.waitForExistence(timeout: 5)); groups.tap()
            app.buttons["Грудь"].tap()
            if !app.buttons["Спина"].exists { groups.tap() }
            app.buttons["Спина"].tap()
            if app.buttons["Спина"].exists {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.13)).tap()
            }
            XCTAssertTrue(app.staticTexts["Грудь, Спина"].waitForExistence(timeout: 5))
            let enabled = NSPredicate(format: "enabled == true")
            XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: enabled, object: save)], timeout: 5), .completed)
            app.terminate(); app.launch()
            XCTAssertTrue(name.waitForExistence(timeout: 15))
            XCTAssertEqual(name.value as? String, "Тяга полотенца для проверки")
            XCTAssertEqual(equipment.value as? String, "Полотенце")
            XCTAssertTrue(save.isEnabled)
            capture(app, "high-definition-draft-" + theme)
            name.tap()
            name.coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: 0.5)).tap()
            name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Тяга полотенца для проверки".count) + "Жим лёжа")
            XCTAssertEqual(name.value as? String, "Жим лёжа")
            XCTAssertFalse(save.isEnabled)
            app.terminate()
        }
    }

    @MainActor func testFeedbackCanClearRatingWithoutChangingComment() {
        for (role, theme) in [("trainer", "dark"), ("student", "light")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", "result", "--audit-namespace", UUID().uuidString]
            app.launch()
            let feedback = app.buttons["Изменить отзыв"]
            for _ in 0..<8 { if feedback.exists && feedback.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(feedback.waitForExistence(timeout: 15)); feedback.tap()
            let picker = app.buttons["Самочувствие"]
            XCTAssertTrue(picker.waitForExistence(timeout: 5)); picker.tap()
            app.buttons["Без оценки"].tap()
            let comment = app.textFields["Комментарий"]
            comment.tap(); comment.typeText("Отзыв без оценки")
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            capture(app, "high-feedback-no-rating-" + role)
            app.buttons["Сохранить обратную связь"].tap()
            XCTAssertTrue(app.staticTexts["Отзыв без оценки"].waitForExistence(timeout: 5))
            feedback.tap(); picker.tap()
            XCTAssertTrue(app.buttons["Без оценки"].exists)
            capture(app, "high-feedback-reopened-" + role)
            app.terminate()
        }
    }

    @MainActor func testHighPriorityExerciseLayout() {
        for theme in ["light", "dark"] {
            for route in ["editor", "active"] { captureRoute(route, role: "trainer", theme: theme) }
            captureRoute("active", role: "student", theme: theme)
        }
    }

    @MainActor func testWorkoutEditorFinalActionAboveTabs() {
        captureRoute("editor", role: "trainer", theme: "light")
    }

    @MainActor func testHighPriorityLargeTextLayout() {
        for role in ["trainer", "student"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", "dark", "--audit-screen", "active", "--audit-namespace", UUID().uuidString,
                "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
            app.launch()
            let comment = app.buttons["Добавить комментарий"].firstMatch
            for _ in 0..<18 { if comment.exists && comment.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(comment.waitForExistence(timeout: 10))
            XCTAssertTrue(comment.isHittable)
            // XCTest can report 43.99997 pt for a 44 pt control after scrolling.
            XCTAssertGreaterThanOrEqual(comment.frame.height, 44 - 0.001)
            XCTAssertLessThanOrEqual(comment.frame.maxX, app.frame.width)
            comment.tap()
            let field = app.textFields["Комментарий к упражнению"].firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            for _ in 0..<8 { if field.isHittable { break }; app.swipeUp() }
            field.tap(); field.typeText("Проверь технику")
            capture(app, "high-large-text-keyboard-" + role)
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            let hide = app.buttons["Скрыть комментарий"].firstMatch
            for _ in 0..<8 { if hide.isHittable { break }; app.swipeUp() }
            hide.tap()
            XCTAssertFalse(field.exists)
            capture(app, "high-large-text-footer-" + role)
            app.terminate()
        }
    }

    @MainActor func testFinishWithNoSetsOrZeroRepetitions() {
        for (role, theme) in [("student", "dark"), ("trainer", "light")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", "active",
                                   "--audit-single-set", "--audit-namespace", UUID().uuidString]
            app.launch()
            defer { app.terminate() }
            let amount = app.textFields["Фактически, повторы, подход 1"]
            let add = app.buttons["Добавить подход"]
            let remove = app.buttons["Удалить последний подход"]
            XCTAssertTrue(amount.waitForExistence(timeout: 12))
            if role == "student" {
                remove.tap()
                XCTAssertFalse(amount.exists)
                XCTAssertFalse(remove.exists)
                capture(app, "zero-active-" + role)
                add.tap()
                XCTAssertEqual(amount.value as? String, "0")
                XCTAssertEqual(app.textFields["Фактический вес подхода 1, кг"].value as? String, "0")
                capture(app, "zero-added-" + role)
                remove.tap()
                XCTAssertFalse(amount.exists)
            } else {
                amount.tap()
                amount.typeText(XCUIKeyboardKey.delete.rawValue)
                XCTAssertEqual(amount.placeholderValue, "0")
                capture(app, "zero-cleared-" + role)
                app.buttons["dismiss-keyboard"].firstMatch.tap()
                XCTAssertEqual(amount.value as? String, "0")
                add.tap()
                XCTAssertEqual(app.textFields["Фактически, повторы, подход 2"].value as? String, "0")
                XCTAssertEqual(app.textFields["Фактический вес подхода 2, кг"].value as? String, "75,5")
                remove.tap()
                XCTAssertFalse(app.textFields["Фактически, повторы, подход 2"].exists)
            }
            let finish = app.buttons["Завершить тренировку"]
            if !finish.isHittable { app.swipeUp() }
            finish.tap()
            let confirm = app.buttons["Подтвердить завершение"]
            XCTAssertTrue(confirm.waitForExistence(timeout: 5))
            if !confirm.isHittable { app.swipeUp() }
            confirm.tap()
            XCTAssertTrue(app.navigationBars["Результат тренировки"].waitForExistence(timeout: 10))
            app.swipeUp()
            if role == "student" {
                XCTAssertTrue(app.staticTexts["Нет записанных подходов"].exists)
            } else {
                let result = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Подход 1, 0 повторов")).firstMatch
                XCTAssertEqual(result.value as? String, "Не выполнен")
                XCTAssertTrue(result.label.contains("75,5 кг"))
            }
            capture(app, "zero-result-" + role)
        }
    }

    @MainActor func testRemoveSetsOneAtATime() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-trainer", "--audit-screen", "active", "--audit-namespace", UUID().uuidString]
        app.launch()
        let fields = app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "Фактически, повторы, подход"))
        XCTAssertTrue(fields.firstMatch.waitForExistence(timeout: 10))
        let remove = app.buttons["Удалить последний подход"].firstMatch
        for _ in 0..<8 { if remove.isHittable { break }; app.swipeUp() }
        for _ in 0..<3 {
            let before = fields.count
            remove.tap()
            XCTAssertEqual(fields.count, before - 1)
        }
        capture(app, "one-set-removal")
        app.terminate()
        for theme in ["light", "dark"] { captureRoute("definition", role: "trainer", theme: theme) }
    }
    @MainActor func testExerciseControlsOpenDirectly() {
        for (role, theme) in [("trainer", "light"), ("student", "dark")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", "active", "--audit-namespace", UUID().uuidString]
            app.launch()
            let reorder = app.buttons["Изменить порядок упражнений"]
            XCTAssertTrue(reorder.waitForExistence(timeout: 10)); reorder.tap()
            XCTAssertTrue(app.navigationBars["Порядок упражнений"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.navigationBars["План выполнения"].exists)
            capture(app, "direct-order-" + role + "-" + theme)
            app.buttons["Готово"].tap()
            app.buttons["Добавить упражнение"].tap()
            let add = app.buttons["Добавить Боковая планка"]
            XCTAssertTrue(add.waitForExistence(timeout: 5)); add.tap()
            capture(app, "selected-exercise-" + role + "-" + theme)
            app.buttons["Готово"].tap()
            let comment = app.buttons["Добавить комментарий"].firstMatch
            for _ in 0..<8 { if comment.exists && comment.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(comment.waitForExistence(timeout: 5)); comment.tap()
            let field = app.textFields["Комментарий к упражнению"]
            XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap(); field.typeText("Держи локти вдоль тела")
            capture(app, "exercise-comment-" + role + "-" + theme)
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            app.buttons["Скрыть комментарий"].firstMatch.tap()
            XCTAssertFalse(field.exists)
            app.terminate()
        }
    }
    @MainActor func testUnifiedFinishAndHistoryCorrection() {
        for (role, theme) in [("trainer", "dark"), ("student", "light")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", "active", "--audit-namespace", UUID().uuidString]
            app.launch()
            let finish = app.buttons["Завершить тренировку"]
            for _ in 0..<18 { if finish.exists && finish.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(finish.waitForExistence(timeout: 10)); finish.tap()
            XCTAssertFalse(app.images["Динозавр показывает большой палец"].exists)
            XCTAssertTrue(app.staticTexts["Как прошла тренировка?"].exists)
            XCTAssertEqual(app.switches["Списать одно занятие"].exists, role == "trainer")
            capture(app, "unified-finish-" + role + "-" + theme)
            app.terminate()
        }
    }

    @MainActor func testCorrectedAmountRemainsCompleted() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-trainer", "--audit-screen", "result", "--audit-namespace", UUID().uuidString]
        app.launch()
        let edit = app.buttons["Исправить результат"]
        for _ in 0..<10 { if edit.exists && edit.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(edit.waitForExistence(timeout: 10)); edit.tap()
        XCTAssertTrue(app.textFields["Название тренировки"].waitForExistence(timeout: 5))
        capture(app, "history-correction")
        let amount = app.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "Фактически,")).firstMatch
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        amount.tap()
        let previous = amount.value as? String ?? ""
        amount.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: previous.count) + "37")
        app.buttons["dismiss-keyboard"].firstMatch.tap()
        let saveChanges = app.buttons["Сохранить исправления"]
        for _ in 0..<20 { if saveChanges.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(saveChanges.isHittable)
        saveChanges.tap()
        XCTAssertTrue(app.navigationBars["Результат тренировки"].waitForExistence(timeout: 8))
        let corrected = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Подход 1, 37")).firstMatch
        for _ in 0..<12 { if corrected.exists { break }; app.swipeUp() }
        XCTAssertTrue(corrected.exists, app.debugDescription)
        XCTAssertEqual(corrected.value as? String, "Выполнен")
        app.terminate()
    }

    @MainActor func testServerValueReplacesFocusedNumericText() {
        for theme in ["dark", "light"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-student", "-appearance", theme, "--audit-screen", "numeric-sync", "--audit-namespace", UUID().uuidString]
            app.launch()
            let field = app.textFields["Повторы"]
            XCTAssertTrue(field.waitForExistence(timeout: 15))
            app.buttons["Запланировать серверное обновление"].tap()
            field.tap(); field.typeText("22")
            XCTAssertEqual(field.value as? String, "22")
            let serverText = NSPredicate(format: "value == %@", "20")
            expectation(for: serverText, evaluatedWith: field)
            waitForExpectations(timeout: 10)
            app.terminate()
        }
    }
    override func setUpWithError() throws { continueAfterFailure = false }
    @MainActor func testProgressRepetitionChartSelectsSession() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "progress-detail"]
            app.launch()
            let chart = app.descendants(matching: .any)["progress-repetition-chart"].firstMatch
            XCTAssertTrue(chart.waitForExistence(timeout: 10))
            let date = app.staticTexts["progress-selected-date"]
            let latest = date.label
            capture(app, "progress-" + theme + "-latest")
            chart.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.5)).tap()
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", latest), object: date)
            XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 5), .completed)
            XCTAssertNotEqual(date.label, latest)
            XCTAssertTrue(app.buttons["progress-next-session"].isEnabled)
            capture(app, "progress-" + theme + "-selected")
            app.terminate()
        }
    }

    @MainActor func testProgressLargeHistoryRemainsInteractive() {
        for (role, theme) in [("student", "dark"), ("trainer", "light")] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", role == "trainer" ? "progress" : "home", "--audit-large-progress"]
            app.launch()
            let first = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "progress-summary-")).firstMatch
            for _ in 0..<10 { if first.exists && first.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(first.waitForExistence(timeout: 10)); first.tap()
            let previous = app.buttons["progress-previous-session"], next = app.buttons["progress-next-session"]
            for _ in 0..<12 {
                let bottom = app.tabBars.firstMatch.frame.minY
                if previous.exists && previous.isHittable && previous.frame.maxY < bottom { break }
                app.swipeUp()
            }
            XCTAssertTrue(previous.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["По месяцам · последнее занятие месяца"].exists)
            for _ in 0..<3 {
                let date = app.staticTexts["progress-selected-date"]
                let before = date.label
                let start = Date(); previous.tap()
                XCTAssertNotEqual(date.label, before)
                XCTAssertLessThan(Date().timeIntervalSince(start), 10, "Date selection blocked the UI")
                XCTAssertTrue(next.isEnabled)
            }
            capture(app, "progress-large-history-" + role + "-" + theme)
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(first.waitForExistence(timeout: 5))
            app.swipeUp(); app.swipeUp(); app.swipeDown()
            capture(app, "progress-long-feed-" + role + "-" + theme)
            app.terminate()
        }
    }
    @MainActor func testTrainerScreenInventory() {
        let routes = ["home", "calendar", "students", "student", "invited", "student-form", "invite", "repeat", "editor", "new-editor", "assignment", "history", "result", "progress", "ledger", "payment", "edit-payment", "library", "definition", "exercise-picker", "instruction", "instruction-editor", "reorder", "active", "structure", "profile", "telegram", "notes", "notes-calendar", "empty-home", "error", "design-kit"]
        for theme in ["light", "dark"] { for route in routes { captureRoute(route, role: "trainer", theme: theme) } }
    }
    @MainActor func testStudentScreenInventory() {
        for theme in ["light", "dark"] {
            for route in ["home", "calendar", "assignment", "reschedule", "active", "history", "result", "feedback", "progress", "profile", "student-form", "telegram", "notes", "notes-calendar", "empty-home"] { captureRoute(route, role: "student", theme: theme) }
        }
    }
    @MainActor func testPersistentPickerTitles() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication(); app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "repeat"]; app.launch()
            XCTAssertTrue(app.navigationBars["Выбрать тренировку"].waitForExistence(timeout: 15)); capture(app, "picker-title-" + theme); app.terminate()
            app.launchArguments = ["--audit-sign-in", "-appearance", theme]; app.launch()
            XCTAssertTrue(app.buttons["Ученик по приглашению"].waitForExistence(timeout: 15)); app.buttons["Ученик по приглашению"].tap()
            XCTAssertTrue(app.navigationBars["Приглашение"].waitForExistence(timeout: 5)); capture(app, "invitation-title-" + theme); app.terminate()
        }
    }
    @MainActor func testSubscriptionActionsRemainReadable() {
        for large in [false, true] {
            let app = XCUIApplication(); app.launchArguments = ["--demo-trainer", "-appearance", large ? "dark" : "light", "--audit-screen", "student"]
            if large { app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] }
            app.launch(); XCTAssertTrue(app.buttons["История"].waitForExistence(timeout: 15))
            let renew = app.buttons["Продлить"]
            for _ in 0..<16 { if renew.isHittable { break }; app.swipeUp() }
            XCTAssertTrue(renew.isHittable)
            XCTAssertLessThanOrEqual(renew.frame.maxX, app.frame.maxX)
            capture(app, large ? "subscription-actions-largest" : "subscription-actions-normal")
            if !large { XCTAssertLessThan(app.staticTexts["Продлить"].frame.height, 30) }
            else { XCTAssertLessThan(renew.frame.height, 120) }
            renew.tap(); XCTAssertTrue(app.textFields["Количество занятий"].waitForExistence(timeout: 5)); app.terminate()
        }
    }
    @MainActor func testProductPolishScreens() {
        for theme in ["light", "dark"] {
            for route in ["students", "result", "definition", "history", "progress-detail", "notes-calendar"] { captureRoute(route, role: "trainer", theme: theme) }
        }
    }
    @MainActor func testSecondaryStatesInventory() {
        for theme in ["light", "dark"] {
            for route in ["finish", "invite-ready", "notes-conflict", "empty-library", "empty-history", "empty-progress", "long-editor"] { captureRoute(route, role: "trainer", theme: theme) }
        }
    }
    @MainActor func testTrainerCannotAcceptStudentInvitation() {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-trainer"]
        app.launch()
        app.open(URL(string: "reppy://invite?token=" + String(repeating: "a", count: 64))!)
        let accept = app.buttons["Принять приглашение"]
        XCTAssertTrue(accept.waitForExistence(timeout: 8))
        XCTAssertFalse(accept.isEnabled)
        XCTAssertTrue(app.staticTexts["Ты вошёл как тренер. Чтобы принять приглашение, войди в аккаунт ученика."].exists)
        capture(app, "sms-invite-trainer")
    }

    @MainActor func testPhoneSignInForm() throws {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--audit-sign-in", "--audit-phone-auth", "-appearance", theme]
            app.launch()
            XCTAssertTrue(app.buttons["Telegram и другие способы"].waitForExistence(timeout: 15))
            app.buttons["Telegram и другие способы"].tap()
            let login = app.buttons["Войти по телефону"]
            XCTAssertTrue(login.waitForExistence(timeout: 15))
            guard login.isEnabled else { throw XCTSkip("Configure public Supabase settings to enable sign-in") }
            capture(app, "sms-login-" + theme)
            login.tap()
            let field = app.textFields["Номер телефона"]
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            let send = app.buttons["send-sms-code"]
            XCTAssertFalse(send.isEnabled)
            field.tap(); field.typeText("89123456789")
            XCTAssertTrue(send.isEnabled)
            capture(app, "sms-phone-" + theme)
            app.terminate()
        }
    }

    @MainActor func testEmailNetworkErrorsKeepAddressAndCodeForRetry() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-email-dns", "--audit-verify-service", "-appearance", "light"]
        app.launch()
        let field = app.textFields["Электронная почта"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap(); field.typeText("test@example.com")
        app.buttons["dismiss-keyboard"].firstMatch.tap()
        let send = app.buttons["Получить код"]
        send.tap()
        XCTAssertTrue(app.staticTexts["Не удалось найти сервер REPPY. Попробуй ещё раз позже."].waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "test@example.com")
        XCTAssertTrue(send.isEnabled)
        capture(app, "email-error-dns")
        send.tap()
        let code = app.textFields["Введи 6 цифр"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap(); code.typeText("123456")
        XCTAssertTrue(app.staticTexts["Сервер REPPY временно недоступен. Попробуй ещё раз позже."].waitForExistence(timeout: 5))
        XCTAssertEqual(code.value as? String, "123456")
        capture(app, "email-error-service")
        app.buttons["Проверить ещё раз"].tap()
        XCTAssertTrue(app.buttons["Ученики"].waitForExistence(timeout: 8))
        app.terminate()
    }

    @MainActor func testInvitationDeepLinkShowsDNSFailure() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-preview-dns", "-appearance", "light"]
        app.launch()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 10))
        app.open(URL(string: "reppy://invite?token=" + String(repeating: "a", count: 64))!)
        capture(app, "invitation-error-dns")
        XCTAssertTrue(app.buttons["Проверить ещё раз"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Не удалось найти сервер REPPY. Попробуй ещё раз позже."].exists)
        app.terminate()
    }

    @MainActor func testInvitationConnectionFailureAllowsRetry() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-preview-connection", "-appearance", "dark"]
        app.launch()
        let open = app.buttons["Ученик по приглашению"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        open.tap()
        let input = app.textFields["Приглашение"]
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap(); input.typeText("https://reppyapp.ru/#/invite/" + String(repeating: "a", count: 64))
        app.navigationBars.buttons["Готово"].tap()
        capture(app, "invitation-error-network")
        let retry = app.buttons["Проверить ещё раз"]
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Связь прервалась. Проверь подключение и попробуй ещё раз."].exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "новую ссылку")).firstMatch.exists)
        retry.tap()
        XCTAssertTrue(app.textFields["Имя и фамилия"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Имя и фамилия"].value as? String, "Анна Петрова")
        app.terminate()
    }

    @MainActor private func legacyAccount(_ id: String, student: Bool = false, extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-legacy-email", "--audit-namespace", id, "-appearance", student ? "dark" : "light"]
        if student { app.launchArguments.append("--audit-legacy-student") }
        app.launchArguments += extra
        app.launch()
        XCTAssertTrue(app.buttons["Профиль"].waitForExistence(timeout: 10))
        return app
    }

    @MainActor func testEmailPromptPostponedOnlyForOneAccount() {
        let account = UUID().uuidString
        let app = legacyAccount(account)
        let title = app.staticTexts["Добавь почту для входа"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let link = app.buttons["Привязать почту"]
        let later = app.buttons["Позже"]
        XCTAssertEqual(link.frame.height, 48, accuracy: 1)
        XCTAssertEqual(later.frame.height, 48, accuracy: 1)
        XCTAssertEqual(link.frame.minY, later.frame.minY, accuracy: 1)
        capture(app, "email-offer-trainer")
        link.tap()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 5))
        app.buttons["Закрыть"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        later.tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["Профиль"].waitForExistence(timeout: 10))
        XCTAssertFalse(title.exists)
        capture(app, "email-offer-later")
        app.buttons["Профиль"].tap()
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        app.terminate()
        let other = legacyAccount(UUID().uuidString)
        XCTAssertTrue(other.staticTexts["Добавь почту для входа"].waitForExistence(timeout: 5))
        other.terminate()
    }

    @MainActor func testStudentEmailPromptLinksAndUpdatesProfile() {
        let app = legacyAccount(UUID().uuidString, student: true)
        let title = app.staticTexts["Добавь почту для входа"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        capture(app, "email-offer-student")
        app.buttons["Привязать почту"].tap()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 5))
        capture(app, "email-offer-sheet")
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        code.tap(); code.typeText("123456")
        XCTAssertTrue(code.waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.buttons["Профиль"].waitForExistence(timeout: 6))
        XCTAssertFalse(title.exists)
        XCTAssertTrue(app.staticTexts["Почта привязана"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["test@example.com"].exists)
        capture(app, "email-offer-complete")
        app.buttons["Профиль"].tap()
        XCTAssertTrue(app.staticTexts["test@example.com"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["Привязать почту"].exists)
        capture(app, "email-offer-linked")
        app.terminate()
    }

    @MainActor func testEmailPromptRespectsUnconfirmedAddressAndLargeType() {
        let unconfirmed = legacyAccount(UUID().uuidString, extra: ["--audit-unconfirmed-email"])
        XCTAssertFalse(unconfirmed.staticTexts["Добавь почту для входа"].exists)
        unconfirmed.buttons["Профиль"].tap()
        XCTAssertTrue(unconfirmed.staticTexts["Почта ещё не подтверждена."].waitForExistence(timeout: 5))
        XCTAssertFalse(unconfirmed.buttons["Привязать почту"].exists)
        capture(unconfirmed, "email-offer-unconfirmed")
        unconfirmed.terminate()
        let app = legacyAccount(UUID().uuidString, extra: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"])
        let later = app.buttons["Позже"]
        for _ in 0..<4 { if later.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(later.isHittable)
        XCTAssertGreaterThan(later.frame.minY, app.buttons["Привязать почту"].frame.maxY)
        capture(app, "email-offer-large")
        later.tap()
        XCTAssertTrue(later.waitForNonExistence(timeout: 5))
        app.terminate()
    }

    @MainActor func testLinkEmailToLegacyProfile() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-legacy-email", "-appearance", "dark"]
        app.launch()
        XCTAssertTrue(app.buttons["Профиль"].waitForExistence(timeout: 10))
        app.buttons["Профиль"].tap()
        let link = app.buttons["Привязать почту"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["legacy@users.reppy.invalid"].exists)
        if !link.isHittable { app.swipeUp() }
        capture(app, "email-profile")
        link.tap()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 5))
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        code.tap(); code.typeText("123450")
        XCTAssertTrue(app.staticTexts["Код неверный или устарел. Попробуй ещё раз."].waitForExistence(timeout: 5))
        capture(app, "email-invalid-code")
        XCTAssertEqual(code.value as? String ?? "", "")
        code.typeText("123 456")
        XCTAssertTrue(app.staticTexts["Почта привязана"].waitForExistence(timeout: 7))
        XCTAssertTrue(app.staticTexts["test@example.com"].waitForExistence(timeout: 7))
        XCTAssertFalse(app.buttons["Привязать почту"].exists)
        capture(app, "email-linked")
        app.terminate()
    }

    @MainActor func testEmailLargeTextAccess() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "-appearance", "dark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 10))
        capture(app, "email-large-text")
        let alternatives = app.buttons["Telegram и другие способы"]
        for _ in 0..<10 { if alternatives.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(alternatives.isHittable)
        alternatives.tap()
        let demo = app.buttons["Посмотреть демо"]
        for _ in 0..<10 { if demo.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(demo.isHittable)
        capture(app, "email-large-options")
        app.terminate()
    }

    @MainActor func testEmailLongAddressAndResend() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "-appearance", "dark"]
        app.launch()
        let field = app.textFields["Электронная почта"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let long = "reppy.trainer.with.an.extended.address.for.testing@example.com"
        field.tap(); field.typeText(long)
        app.buttons["dismiss-keyboard"].firstMatch.tap()
        app.buttons["Получить код"].tap()
        let code = app.textFields["Введи 6 цифр"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        capture(app, "email-long-email")
        let resend = app.buttons["Отправить ещё раз"]
        XCTAssertTrue(resend.waitForExistence(timeout: 65))
        app.buttons["Изменить почту"].tap()
        let resume = app.buttons["Ввести код"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        resume.tap()
        XCTAssertTrue(resend.waitForExistence(timeout: 5))
        capture(app, "email-resend")
        resend.tap()
        XCTAssertTrue(app.staticTexts["email-countdown"].waitForExistence(timeout: 5))
        XCTAssertFalse(resend.exists)
        app.terminate()
    }

    @MainActor func testEmailRateLimitedVerificationWaitsForRetry() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-verify-limit", "-appearance", "light"]
        app.launch()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 10))
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        code.typeText("123456")
        XCTAssertTrue(app.staticTexts["email-verify-countdown"].waitForExistence(timeout: 5))
        let retry = app.buttons["Проверить ещё раз"]
        XCTAssertFalse(retry.exists)
        XCTAssertEqual(code.value as? String, "123456")
        capture(app, "email-cooldown")
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        retry.tap()
        XCTAssertTrue(app.buttons["Ученики"].waitForExistence(timeout: 8))
        app.terminate()
    }

    @MainActor func testEmailReturnToCode() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "-appearance", "light"]
        app.launch()
        let field = app.textFields["Электронная почта"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        let more = app.buttons["Telegram и другие способы"]
        more.tap()
        capture(app, "email-login-options")
        more.tap()
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        capture(app, "email-login-code")
        code.typeText("123450")
        let invalid = app.staticTexts["Код неверный или устарел. Попробуй ещё раз."]
        XCTAssertTrue(invalid.waitForExistence(timeout: 5))
        app.buttons["Изменить почту"].tap()
        XCTAssertFalse(invalid.exists)
        let resume = app.buttons["Ввести код"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        capture(app, "email-address-change")
        field.tap(); field.typeText("x")
        XCTAssertTrue(app.buttons["Получить код"].isEnabled)
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        resume.tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        XCTAssertEqual(code.value as? String ?? "", "")
        XCTAssertTrue(app.staticTexts["email-countdown"].exists)
        XCTAssertFalse(invalid.exists)
        code.typeText("123456")
        XCTAssertTrue(app.buttons["Ученики"].waitForExistence(timeout: 8))
        app.terminate()
    }

    @MainActor func testResumeInvitationFromEmailLogin() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "--audit-resume-invitation", "-appearance", "light"]
        app.launch()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 10))
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        code.tap(); code.typeText("123456")
        let accept = app.buttons["Принять приглашение"]
        XCTAssertTrue(accept.waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Имя и фамилия"].value as? String, "Анна Петрова Иванова")
        XCTAssertFalse(app.buttons["Создать кабинет"].exists)
        capture(app, "email-resume")
        accept.tap()
        XCTAssertTrue(app.buttons["Календарь"].waitForExistence(timeout: 8))
        app.terminate()
    }

    @MainActor func testTrainerCanRetrieveActiveInvitation() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication()
            app.launchArguments = ["--demo-trainer", "-appearance", theme, "--audit-screen", "invited",
                                   "--audit-namespace", UUID().uuidString]
            app.launch()
            let link = app.buttons["Ссылка приглашения"]
            XCTAssertTrue(link.waitForExistence(timeout: 10))
            if !link.isHittable { app.swipeUp() }
            link.tap()
            let retrieve = app.buttons["Получить ссылку"]
            XCTAssertTrue(retrieve.waitForExistence(timeout: 5))
            capture(app, "invitation-reuse-" + theme)
            retrieve.tap()
            XCTAssertTrue(app.buttons["Скопировать ссылку"].waitForExistence(timeout: 5))
            app.terminate()
        }
    }

    @MainActor func testEmailTrainerAndInvitation() {
        let app = XCUIApplication()
        app.launchArguments = ["--audit-email-auth", "-appearance", "light"]
        app.launch()
        XCTAssertTrue(app.buttons["Регистрация тренера"].waitForExistence(timeout: 15))
        capture(app, "email-login")
        app.buttons["Регистрация тренера"].tap()
        let name = app.textFields["Имя и фамилия"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        capture(app, "email-registration")
        name.tap(); name.typeText("Анна Петрова")
        requestEmailCode(app)
        let code = app.textFields["Введи 6 цифр"]
        capture(app, "email-code")
        code.tap(); code.typeText("123456")
        XCTAssertTrue(app.buttons["Пригласить ученика"].waitForExistence(timeout: 8))
        app.buttons["Пригласить ученика"].tap()
        let pupil = app.textFields["Имя ученика"]
        XCTAssertTrue(pupil.waitForExistence(timeout: 5))
        pupil.tap(); pupil.typeText("Александр")
        app.buttons["dismiss-keyboard"].firstMatch.tap()
        capture(app, "email-create-link")
        app.buttons["Создать ссылку"].tap()
        XCTAssertTrue(app.buttons["Поделиться"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Скопировать ссылку"].isEnabled)
        capture(app, "email-link")
        app.terminate()

        app.launchArguments = ["--audit-email-auth", "-appearance", "dark"]
        app.launch()
        XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 10))
        capture(app, "email-login-dark")
        app.open(URL(string: "reppy://invite?token=" + String(repeating: "a", count: 64))!)
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        XCTAssertEqual(name.value as? String, "Анна Петрова")
        capture(app, "email-invitation")
        app.swipeUp()
        XCTAssertTrue(app.buttons["Закрыть приглашение"].isHittable)
        capture(app, "email-invitation-scrolled")
        app.swipeDown()
        name.tap(); name.typeText(" Иванова")
        requestEmailCode(app)
        capture(app, "email-invitation-code")
        code.tap(); code.typeText("123456")
        let accept = app.buttons["Принять приглашение"]
        XCTAssertTrue(accept.waitForExistence(timeout: 5))
        XCTAssertEqual(name.value as? String, "Анна Петрова Иванова")
        capture(app, "email-accept")
        accept.tap()
        XCTAssertTrue(app.buttons["Календарь"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Ученики"].exists)
        app.terminate()
    }

    @MainActor private func requestEmailCode(_ app: XCUIApplication) {
        let field = app.textFields["Электронная почта"]
        field.tap(); field.typeText("test@example.com")
        app.buttons["dismiss-keyboard"].firstMatch.tap()
        app.buttons["Получить код"].tap()
        XCTAssertTrue(app.textFields["Введи 6 цифр"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["email-countdown"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["Отправить ещё раз"].exists)
        XCTAssertFalse(app.buttons["Подтвердить"].exists)
    }

    @MainActor func testAuthenticationInventory() {
        for theme in ["light", "dark"] {
            let app = XCUIApplication(); app.launchArguments = ["--audit-sign-in", "-appearance", theme]; app.launch()
            XCTAssertTrue(app.textFields["Электронная почта"].waitForExistence(timeout: 15)); capture(app, "auth-" + theme + "-sign-in")
            app.buttons["Ученик по приглашению"].tap()
            XCTAssertTrue(app.textFields["Приглашение"].waitForExistence(timeout: 5)); capture(app, "auth-" + theme + "-invitation")
            app.textFields["Приглашение"].tap(); app.textFields["Приглашение"].typeText("draft-token")
            app.buttons["dismiss-keyboard"].firstMatch.tap()
            app.navigationBars.buttons["Назад"].tap()
            XCTAssertTrue(app.buttons["Ученик по приглашению"].waitForExistence(timeout: 5))
            app.buttons["Telegram и другие способы"].tap()
            if !app.buttons["Посмотреть демо"].isHittable { app.swipeUp() }
            app.buttons["Посмотреть демо"].tap()
            XCTAssertTrue(app.buttons["Демо тренера"].waitForExistence(timeout: 5)); capture(app, "auth-" + theme + "-demo")
            app.terminate(); app.launchArguments += ["--audit-registration"]; app.launch()
            XCTAssertTrue(app.buttons["Создать кабинет"].waitForExistence(timeout: 15)); capture(app, "auth-" + theme + "-registration"); app.terminate()
        }
    }
    @MainActor func testHistoryProgressAndRescheduleFlow() {
        let app = XCUIApplication(); app.launchArguments = ["--demo-student", "-appearance", "light"]; app.launch()
        XCTAssertTrue(app.buttons["Календарь"].waitForExistence(timeout: 15)); app.buttons["Календарь"].tap()
        let history = app.buttons["История тренировок"]
        for _ in 0..<8 { if history.isHittable { break }; app.swipeUp() }; history.tap()
        XCTAssertTrue(app.navigationBars["История тренировок"].waitForExistence(timeout: 5))
        app.buttons["Посмотреть результат"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Длительность"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.images["Динозавр показывает большой палец"].exists)
        app.terminate(); app.launchArguments += ["--audit-screen", "progress"]; app.launch()
        XCTAssertTrue(app.navigationBars["Все упражнения"].waitForExistence(timeout: 15))
        let exercise = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Жим ногами")).firstMatch
        XCTAssertTrue(exercise.waitForExistence(timeout: 5)); exercise.tap()
        for _ in 0..<5 { if app.buttons["progress-previous-session"].exists && app.buttons["progress-previous-session"].isHittable { break }; app.swipeUp() }
        XCTAssertTrue(app.buttons["progress-previous-session"].waitForExistence(timeout: 5)); XCTAssertTrue(app.buttons["progress-previous-session"].isEnabled)
        app.buttons["progress-previous-session"].tap(); XCTAssertTrue(app.buttons["progress-next-session"].isEnabled)
        app.terminate(); app.launchArguments = ["--demo-student", "-appearance", "light"]; app.launch()
        XCTAssertTrue(app.buttons["Посмотреть тренировку"].firstMatch.waitForExistence(timeout: 15)); app.buttons["Посмотреть тренировку"].firstMatch.tap()
        let start = app.buttons["Начать тренировку"], reschedule = app.buttons["Предложить другое время"]
        XCTAssertTrue(reschedule.waitForExistence(timeout: 5)); XCTAssertLessThan(start.frame.minY, reschedule.frame.minY)
        reschedule.tap(); XCTAssertTrue(app.navigationBars["Перенос"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Отправить тренеру"].isEnabled)
        capture(app, "flow-reschedule-initial-date")
        app.navigationBars.buttons["form-cancel"].tap(); XCTAssertTrue(start.waitForExistence(timeout: 5)); XCTAssertFalse(app.staticTexts["Запрошен перенос"].exists)
        app.terminate()
    }
    @MainActor func testSmallPhoneKeyScreens() {
        for theme in ["light", "dark"] {
            for route in ["profile", "student-form", "editor", "history", "progress", "progress-detail", "instruction-editor", "exercise-picker", "payment", "repeat", "library", "definition"] { captureRoute(route, role: "trainer", theme: theme) }
            for route in ["assignment", "reschedule", "feedback"] { captureRoute(route, role: "student", theme: theme) }
        }
    }
    @MainActor private func captureRoute(_ route: String, role: String, theme: String) {
        let app = XCUIApplication()
        app.launchArguments = ["--demo-" + role, "-appearance", theme, "--audit-screen", route, "--audit-namespace", UUID().uuidString]
        app.launch()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 15))
        // Querying the hierarchy waits for presentation and SwiftUI layout to settle.
        _ = app.debugDescription
        switch route {
        case "finish":
            let finish = app.buttons["Завершить тренировку"]
            for _ in 0..<16 { if finish.isHittable { break }; app.swipeUp() }; finish.tap()
            XCTAssertTrue(app.buttons["Подтвердить завершение"].waitForExistence(timeout: 5))
        case "invite-ready":
            let field = app.textFields["Имя ученика"]
            XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap(); field.typeText("Демо ученик")
            app.buttons["dismiss-keyboard"].firstMatch.tap(); app.buttons["Создать ссылку"].tap()
            XCTAssertTrue(app.staticTexts["Ссылка готова"].waitForExistence(timeout: 5))
        case "notes-conflict":
            let resolve = app.buttons["Выбрать версию"]
            XCTAssertTrue(resolve.waitForExistence(timeout: 5)); resolve.tap()
            XCTAssertTrue(app.buttons["Оставить мой текст"].waitForExistence(timeout: 5))
        case "notes-calendar":
            XCTAssertTrue(app.buttons["notes-date-range"].waitForExistence(timeout: 5)); app.buttons["notes-date-range"].tap()
            XCTAssertTrue(app.staticTexts["Выбрать день"].waitForExistence(timeout: 5))
        case "reschedule":
            XCTAssertTrue(app.buttons["Предложить другое время"].waitForExistence(timeout: 5)); app.buttons["Предложить другое время"].tap()
        case "feedback":
            let feedback = app.buttons.matching(NSPredicate(format: "label == %@ OR label == %@", "Как прошла тренировка?", "Изменить отзыв")).firstMatch
            XCTAssertTrue(feedback.waitForExistence(timeout: 5)); feedback.tap()
        default: break
        }
        let name = role + "-" + theme + "-" + route
        capture(app, name + "-top")
        if route == "editor" || route == "active" {
            let action = app.buttons[route == "editor" ? "Сохранить изменения" : "Завершить тренировку"]
            let scroll = app.scrollViews.firstMatch
            let tabBar = app.tabBars.firstMatch
            for _ in 0..<12 {
                if action.isHittable && action.frame.maxY <= tabBar.frame.minY { break }
                scroll.swipeUp()
            }
            XCTAssertTrue(action.isHittable)
            XCTAssertLessThanOrEqual(action.frame.maxY, tabBar.frame.minY)
            capture(app, name + "-bottom")
        } else if !["reorder", "telegram", "empty-home", "feedback", "new-editor"].contains(route) {
            let scroll = app.scrollViews.firstMatch
            if scroll.exists { scroll.swipeUp(); scroll.swipeUp(); capture(app, name + "-bottom") }
            else if app.collectionViews.firstMatch.exists { app.collectionViews.firstMatch.swipeUp(); capture(app, name + "-bottom") }
        }
        app.terminate()
    }
    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        Thread.sleep(forTimeInterval: 0.35) // Allow native sheet presentation to finish before visual capture.
        let screenshot = app.screenshot()
        let image = XCTAttachment(screenshot: screenshot); image.name = name; image.lifetime = .keepAlways; add(image)
        let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("screen-audit")
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true); try screenshot.pngRepresentation.write(to: folder.appendingPathComponent(name + ".png")) } catch { XCTFail("Не удалось сохранить снимок: \(error)") }
    }
}
