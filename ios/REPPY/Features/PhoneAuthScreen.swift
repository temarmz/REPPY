import SwiftUI

struct PhoneAuthScreen: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var linking = false
    var trainerName: String?
    @State private var number = ""
    @State private var destination: String?
    @State private var code = ""
    @State private var register = false
    @State private var error: String?
    @State private var retryAfter = Date.distantPast
    @State private var lastNumber = ""
    @State private var working = false
    @FocusState private var enteringCode: Bool

    var body: some View {
        NavigationStack {
            ReppyPage(back: true, title: linking ? "Привязать телефон" : "Войти по телефону") {
                ReppyStack {
                    if let trainerName { ReppyCaption(text: "Приглашение от тренера — " + trainerName) }
                    if let destination {
                        ReppyCaption(text: "Отправили код на " + destination)
                        ReppyField(title: "Код из SMS", text: $code, keyboard: .numberPad, error: error)
                            .textContentType(.oneTimeCode).focused($enteringCode)
                            .onChange(of: code) { error = nil }
                            .onAppear { enteringCode = true }
                        ReppyButton(title: linking ? "Подтвердить" : "Войти", kind: .primary,
                                    disabled: !PhoneOTP.validCode(code) || !store.networkAvailable) { verify(destination) }
                        sendButton(destination)
                        ReppyButton(title: "Изменить номер") { self.destination = nil; code = ""; error = nil }
                    } else {
                        if !linking {
                            ReppyCaption(text: "Уже входишь через Telegram? Сначала привяжи номер в профиле, чтобы сохранить доступ к своему кабинету.")
                            if trainerName != nil {
                                ReppyCaption(text: "Если номер новый, после подтверждения приглашения появится кабинет ученика.")
                            } else if register {
                                ReppyHeading(text: "Новый кабинет тренера")
                                ReppyCaption(text: "Для нового номера создадим аккаунт. После проверки кода укажи имя.")
                            }
                        }
                        ReppyField(title: "Номер телефона", text: $number, keyboard: .phonePad, error: error, placeholder: "+7 900 000-00-00")
                            .textContentType(.telephoneNumber).onChange(of: number) { error = nil }
                        ReppyCaption(text: "Введи российский мобильный номер, начиная с +7 9 или 8 9.")
                        sendButton(PhoneOTP.number(number))
                        if !linking && trainerName == nil {
                            ReppyButton(title: register ? "У меня уже есть аккаунт" : "Создать кабинет тренера") {
                                register.toggle(); error = nil
                            }
                        }
                    }
                    if working { ProgressView() }
                }.disabled(working || store.busy)
            }.reppyDismissAction(disabled: working)
        }.interactiveDismissDisabled(working)
        .onChange(of: store.invitation) { if !linking { dismiss() } }
    }

    private func sendButton(_ phone: String?) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let remaining = phone == lastNumber ? max(0, Int(ceil(retryAfter.timeIntervalSince(context.date)))) : 0
            ReppyButton(title: remaining > 0 ? "Повтор через \(remaining) с" : (destination == nil ? "Получить код" : "Отправить ещё раз"),
                        kind: destination == nil ? .primary : .secondary,
                        disabled: phone == nil || remaining > 0 || !store.networkAvailable) {
                if let phone { send(phone) }
            }.accessibilityIdentifier("send-sms-code")
        }
    }

    private func send(_ phone: String) {
        guard !working, let api = store.api else { return }
        working = true; error = nil
        Task {
            defer { working = false }
            do {
                try await api.sendSMS(phone: phone, linking: linking, create: register || trainerName != nil)
                lastNumber = phone; retryAfter = Date().addingTimeInterval(60)
                destination = phone; code = ""
            } catch {
                self.error = linking || register || trainerName != nil
                    ? "Не удалось отправить SMS. Проверь номер и повтори попытку позже."
                    : "Не удалось отправить SMS. Проверь, что номер привязан к профилю, или попробуй позже."
            }
        }
    }

    private func verify(_ phone: String) {
        guard !working, let api = store.api else { return }
        working = true; error = nil
        let token = store.invitationToken
        Task {
            defer { working = false }
            do {
                try await api.verifySMS(phone: phone, code: code, linking: linking, invitation: token)
            } catch {
                self.error = error is URLError ? "Проверь подключение и попробуй ещё раз." : "Код неверный или истёк. Проверь его или запроси новый."
                return
            }
            dismiss()
            if !linking { await store.run { try await store.resumeVerifiedSession() } }
        }
    }
}
