import SwiftUI

struct EmailLinkScreen: View {
    @EnvironmentObject private var store: AppStore
    @State private var enteringCode = false

    var body: some View {
        NavigationStack {
            ReppyPage(back: true, title: "Привязать почту") {
                EmailAuthForm(intent: .link, enteringCode: $enteringCode)
            }.reppyDismissAction(disabled: store.busy)
        }.interactiveDismissDisabled(store.busy)
    }
}

struct EmailAuthForm: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var intent: EmailIntent
    @Binding var enteringCode: Bool
    @State private var email = ""
    @State private var code = ""
    @State private var error: (message: String, invalidField: Bool)?
    @State private var retryAfter = Date.distantPast
    @State private var lastEmail = ""
    @FocusState private var codeFocused: Bool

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
                ReppyCaption(text: "Отправили 6 цифр на " + lastEmail)
                ReppyField(title: "Код из письма", text: Binding(get: { code }, set: {
                    code = String($0.filter { $0.isASCII && $0.isNumber }.prefix(6))
                }), keyboard: .numberPad, error: fieldError)
                    .textContentType(.oneTimeCode)
                    .focused($codeFocused)
                    .onAppear { codeFocused = true }
                    .onChange(of: code) {
                        error = nil
                        if EmailOTP.validCode(code) { submit(code) }
                    }
            } else {
                ReppyField(title: "Электронная почта", text: $email, keyboard: .emailAddress, error: fieldError, placeholder: "name@example.com")
                    .textInputAutocapitalization(.never).autocorrectionDisabled().textContentType(.emailAddress)
                    .onChange(of: email) { error = nil }
                    .onSubmit { submit() }
            }
            if let error, !error.invalidField {
                ReppyStatus(message: error.message, error: true)
            }
            if enteringCode {
                ReppyButton(title: store.busy ? "Проверяем…" : "Подтвердить", kind: .primary,
                            disabled: !EmailOTP.validCode(code) || !store.networkAvailable) { submit(code) }
            }
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let remaining = address == lastEmail ? max(0, Int(ceil(retryAfter.timeIntervalSince(context.date)))) : 0
                let title = enteringCode ? "Отправить повторно" : "Получить код"
                ReppyButton(title: remaining > 0 ? "\(title) через \(remaining) с" : title,
                            kind: enteringCode ? .secondary : .primary,
                            disabled: remaining > 0 || !nameValid || address == nil || !store.networkAvailable || store.api == nil) { submit() }
            }
            if enteringCode {
                ReppyButton(title: "Изменить почту") {
                    enteringCode = false
                    code = ""
                    error = nil
                }
            } else if !email.isEmpty && address == nil {
                ReppyCaption(text: "Проверь адрес электронной почты.")
            }
        }.disabled(store.busy)
    }

    private func submit(_ otp: String? = nil) {
        guard !store.busy, store.networkAvailable, let api = store.api, nameValid, let address,
              otp != nil || address != lastEmail || Date() >= retryAfter else { return }
        error = nil
        Task {
            await store.run {
                do {
                    if intent == .link {
                        if try await api.linkEmail(address, code: otp) { dismiss(); return }
                    } else if let otp {
                        try await api.verifyEmail(address, code: otp, intent: intent)
                    } else {
                        try await api.sendEmail(address, intent: intent)
                    }
                } catch {
                    if APIError.isCancellation(error) { return }
                    if case let EmailAuthError.rateLimited(seconds) = error {
                        lastEmail = address
                        retryAfter = Date().addingTimeInterval(TimeInterval(seconds))
                    }
                    let message = EmailAuthError.message(for: error, verifying: otp != nil, intent: intent)
                    switch error {
                    case EmailAuthError.invalidCode where otp != nil,
                         EmailAuthError.unavailable where !enteringCode:
                        self.error = (message, true)
                    default:
                        self.error = (message, false)
                    }
                    return
                }
                if otp != nil {
                    try await store.resumeVerifiedSession()
                } else {
                    lastEmail = address
                    retryAfter = Date().addingTimeInterval(60)
                    code = ""
                    enteringCode = true
                }
            }
        }
    }
}
