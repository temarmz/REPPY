import SwiftUI

struct ProfileScreen: View {
    @EnvironmentObject private var store: AppStore
    @AppStorage("appearance") private var appearance = "system"
    @State private var confirmSignOut = false
    @State private var phoneOpen = false
    @State private var emailOpen = false
    @State private var emailLinked = false
    @State private var user: AuthSession.User?
    @State private var checkError: String?

    private func checkIdentity() async {
        checkError = nil
        do { user = try await store.api?.refreshUser() }
        catch {
            guard !APIError.isCancellation(error) else { return }
            if error is EmailAuthError || error as? APIError == .signedOut { checkError = error.localizedDescription }
            else { checkError = APIError.connectionMessage(for: error) ?? "Не удалось проверить способы входа. Попробуй ещё раз." }
        }
    }
    var body: some View {
        ReppyPage(back: true, title: "Профиль") {
            ReppyProfileIdentity(name: store.profile?.display_name ?? "", role: store.isTrainer ? "Тренер" : "Ученик", student: store.isTrainer ? nil : store.ownStudent)
            if !store.isTrainer, !store.ownRelationshipIDs.isEmpty {
                ForEach(store.data.relationships.filter { store.ownRelationshipIDs.contains($0.id) }) { relationship in
                    ReppyHeading(text: store.data.trainerName(for: relationship.id) ?? "Тренер")
                    ReppySubscriptionSummary(balance: store.data.balance(relationship.id), entries: store.data.subscriptions.filter { $0.relationship_id == relationship.id })
                }
            }
            ReppyHeading(text: "Настройки")
            ReppyAppearancePicker(selection: $appearance)
            if store.isTrainer {
                ReppyLink(title: "Библиотека упражнений", icon: "dumbbell") { ExerciseLibraryScreen() }
                ReppyLink(title: "Открыть дизайн-кит", icon: "square.grid.2x2") { DesignKitScreen() }
            }
            if !store.isDemo {
                ReppyStack {
                    ReppyHeading(text: emailLinked ? "Почта привязана" : "Почта для входа")
                    if let checkError {
                        ReppyText(text: checkError, tone: .error)
                        ReppyButton(title: "Повторить проверку") { Task { await checkIdentity() } }
                    } else if let user {
                        if let email = user.confirmedEmail { ReppyText(text: email) }
                        else if user.canLinkEmail {
                            ReppyCaption(text: "Входи по коду из письма. Все тренировки и доступы сохранятся.")
                            ReppyButton(title: "Привязать почту", icon: "envelope", disabled: store.busy || !store.networkAvailable) {
                                emailOpen = true
                            }
                        } else {
                            ReppyCaption(text: "Почта ещё не подтверждена.")
                        }
                        if store.phoneEnabled {
                            ReppyHeading(text: "Телефон для входа")
                            if let phone = user.confirmedPhone { ReppyCaption(text: "Подтверждён номер •••• " + phone.suffix(4)) }
                            else {
                                ReppyCaption(text: "Привяжи номер, чтобы входить по SMS, когда Telegram недоступен.")
                                ReppyButton(title: "Привязать телефон", icon: "phone", disabled: store.busy || !store.networkAvailable) { phoneOpen = true }
                            }
                        }
                    } else { ProgressView() }
                }.task { await checkIdentity() }
                .sheet(isPresented: $emailOpen, onDismiss: { user = store.api?.session?.user }) {
                    EmailLinkScreen { emailLinked = true }
                }
                .sheet(isPresented: $phoneOpen, onDismiss: { user = store.api?.session?.user }) {
                    PhoneAuthScreen(linking: true)
                }
            }
            ReppyTelegramStatus()
            ReppyDiagnosticExport()
            ReppyButton(title: store.isDemo ? "Выйти из демо" : "Выйти из аккаунта", kind: .danger, disabled: store.busy) { confirmSignOut = true }
        }.onDisappear { emailLinked = false }
        .confirmationDialog("Выйти из аккаунта? Черновики останутся на этом iPhone и будут доступны после входа в тот же аккаунт.", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Выйти", role: .destructive) { Task { await store.signOut() } }
            Button("Отмена", role: .cancel) {}
        }
    }
}
struct TelegramConnectionScreen: View {
    var body: some View { ReppyPage(back: true, title: "Telegram") { ReppyTelegramStatus() } }
}
