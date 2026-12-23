import SwiftUI

struct EmailLinkScreen: View {
    @EnvironmentObject private var store: AppStore
    @State private var enteringCode = false
    var onLinked: () -> Void = {}

    var body: some View {
        NavigationStack {
            ReppyPage(back: true, title: enteringCode ? "Код из письма" : "Привязать почту") {
                EmailAuthForm(intent: .link, enteringCode: $enteringCode, onLinked: onLinked)
            }.reppyDismissAction(disabled: store.busy)
        }.interactiveDismissDisabled(store.busy)
    }
}

struct EmailAuthForm: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var intent: EmailIntent
    var invitationExpiry: Date? = nil
    @Binding var enteringCode: Bool
    var onLinked: () -> Void = {}
    @State private var email = ""
    @State private var code = ""
    @State private var error: (message: String, invalidField: Bool)?
    @State private var delivery = EmailCodeDelivery()
    @State private var checking = false
    @FocusState private var codeFocused: Bool
    @FocusState private var emailFocused: Bool

    private var address: String? { EmailOTP.address(email) }
    private var fieldError: String? { error?.invalidField == true ? error?.message : nil }
    private var nameValid: Bool {
        switch intent {
        case let .trainer(name), let .student(_, .some(name)): return (2...120).contains(name.unicodeScalars.count)
        default: return true
        }
    }

    var body: some View {
        ReppyStack {
            if enteringCode {
                ReppyStack(compact: true) {
                    ReppyCaption(text: "Отправили код на")
                    ReppyText(text: address ?? email)
                }.accessibilityElement(children: .combine)
                ReppyField(title: "Введи 6 цифр", text: Binding(get: { code }, set: { value in
                    let digits = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                    // iOS may commit the same value again when the keyboard closes.
                    guard !store.busy, code != digits else { return }
                    error = nil
                    code = digits
                }), error: fieldError, oneTimeCode: true)
                    .focused($codeFocused)
                    .onAppear { codeFocused = true }
                    .onChange(of: code) {
                        if EmailOTP.validCode(code) { submit(code) }
                    }
            } else {
                ReppyField(title: "Электронная почта", text: $email, keyboard: .emailAddress,
                           error: fieldError, placeholder: "name@example.com")
                    .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.emailAddress)
                    .focused($emailFocused)
                    .onChange(of: email) { error = nil }
                    .onChange(of: emailFocused) { if !emailFocused { validateAddress() } }
                    .onSubmit { validateAddress(); continueWithAddress() }
            }
            if let error, !error.invalidField {
                ReppyText(text: error.message, tone: .error)
            }
            if enteringCode && checking {
                ReppyText(text: "Проверяем…", tone: .secondary)
            } else {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    ReppyStack(compact: true) { deliveryActions(now: context.date) }
                }
                if enteringCode {
                    ReppyButton(title: "Изменить почту") {
                        enteringCode = false
                        code = ""
                        error = nil
                        emailFocused = true
                    }
                }
            }
        }
        .environment(\.authControls, true)
        .disabled(store.busy)
        .onChange(of: intent.canCreate) { error = nil }
        .onChange(of: error?.message) { if let error { AccessibilityNotification.Announcement(error.message).post() } }
    }

    @ViewBuilder private func deliveryActions(now: Date) -> some View {
        let remaining = delivery.remaining(address, now: now)
        let resume = !enteringCode && delivery.canResume(address, intent: intent, now: now)
        let pause = delivery.verificationDelay(address, now: now)
        if enteringCode && pause > 0 {
            ReppyText(text: String(format: "Слишком много попыток. Проверить через %d:%02d", pause / 60, pause % 60), tone: .error)
                .monospacedDigit().accessibilityIdentifier("email-verify-countdown")
        } else if enteringCode && EmailOTP.validCode(code) {
            ReppyButton(title: "Проверить ещё раз", kind: .primary, disabled: !store.networkAvailable) { submit(code) }
        }
        if resume {
            ReppyButton(title: "Ввести код", kind: .primary, disabled: !nameValid) { continueWithAddress() }
        } else if remaining > 0 || pause > 0 {
            if !enteringCode || pause == 0 {
                ReppyCaption(text: String(format: "Запросить снова через %d:%02d", remaining / 60, remaining % 60))
                    .monospacedDigit().accessibilityIdentifier("email-countdown")
            }
        } else {
            let title = enteringCode ? "Отправить ещё раз" : "Получить код"
            ReppyButton(title: store.busy ? "Отправляем…" : title, kind: enteringCode ? .secondary : .primary,
                        disabled: !nameValid || address == nil || !store.networkAvailable || store.api == nil) { submit() }
        }
    }

    private func validateAddress() {
        if !email.isEmpty && address == nil { error = ("Проверь адрес электронной почты.", true) }
    }

    private func continueWithAddress() {
        guard !store.busy, nameValid, let address else { return }
        if delivery.canResume(address, intent: intent) {
            error = nil
            enteringCode = true
        } else { submit() }
    }

    private func submit(_ otp: String? = nil) {
        guard !store.busy, store.networkAvailable, let api = store.api, nameValid, let address,
              delivery.verificationDelay(address) == 0,
              otp != nil || delivery.remaining(address) == 0 else { return }
        error = nil
        Task {
            await store.run {
                checking = otp != nil
                defer { checking = false }
                do {
                    if intent == .link {
                        if try await api.linkEmail(address, code: otp) {
                            onLinked()
                            dismiss()
                            return
                        }
                    } else if let otp {
                        try await api.verifyEmail(address, code: otp, intent: intent)
                    } else {
                        try await api.sendEmail(address, intent: intent, invitationExpiry: invitationExpiry)
                    }
                } catch {
                    if APIError.isCancellation(error) { return }
                    if case let EmailAuthError.rateLimited(seconds) = error {
                        delivery.limit(address, seconds: seconds, verifying: otp != nil)
                        AccessibilityNotification.Announcement(error.localizedDescription).post()
                        return
                    }
                    let message = EmailAuthError.message(for: error, verifying: otp != nil, intent: intent)
                    switch error {
                    case EmailAuthError.invalidCode where otp != nil:
                        code = ""
                        self.error = (message, true)
                    case EmailAuthError.unavailable where !enteringCode:
                        self.error = (message, true)
                    default:
                        self.error = (message, false)
                    }
                    return
                }
                if otp != nil {
                    try await store.resumeVerifiedSession()
                } else {
                    delivery.sent(to: address, intent: intent)
                    code = ""
                    enteringCode = true
                }
            }
            if enteringCode {
                if code.isEmpty { codeFocused = true }
                else if error?.invalidField == false { codeFocused = false }
            }
        }
    }
}
