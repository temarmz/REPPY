import Foundation
import Security

// Separate from the session: a lost OTP response may leave no session at all.
struct InvitationDraft: Codable {
    let backend: URL
    let email: String
    let token: String
    let name: String?
    let expiresAt: Date
    var userID: String?
}

protocol SessionVault {
    func readInvitation() throws -> InvitationDraft?
    func saveInvitation(_ draft: InvitationDraft?) throws
    func read() throws -> AuthSession?
    func save(_ session: AuthSession?) throws
}

struct SessionKeychain: SessionVault {
    private let service: String
    init(service: String = (Bundle.main.bundleIdentifier ?? "app.reppy.ios") + ".auth") { self.service = service }
    func read() throws -> AuthSession? { try read(account: "supabase") }
    func save(_ session: AuthSession?) throws { try save(session, account: "supabase") }
    func readInvitation() throws -> InvitationDraft? { try read(account: "invitation") }
    func saveInvitation(_ draft: InvitationDraft?) throws { try save(draft, account: "invitation") }

    private func read<Value: Decodable>(account: String) throws -> Value? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching([kSecClass: kSecClassGenericPassword, kSecAttrService: service,
            kSecAttrAccount: account, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne] as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw APIError.message("Не удалось открыть защищённое хранилище входа.") }
        return try JSONDecoder().decode(Value.self, from: data)
    }
    private func save<Value: Encodable>(_ session: Value?, account: String) throws {
        let query = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account] as [CFString: Any]
        guard let session else {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw APIError.message("Не удалось удалить сохранённый вход.") }; return
        }
        let data = try JSONEncoder().encode(session)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound {
            var values = query; values[kSecValueData] = data
            values[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(values as CFDictionary, nil) == errSecSuccess else { throw APIError.message("Не удалось сохранить защищённый вход.") }
        } else if status != errSecSuccess { throw APIError.message("Не удалось обновить защищённый вход.") }
    }
}
