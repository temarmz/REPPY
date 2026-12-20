import Foundation

public enum InvitationToken {
    private static let webHost = "reppyapp.ru"
    private static let webPath = "/"

    static func webLink(for token: String) -> String {
        "https://\(webHost)\(webPath)#/invite/\(token)"
    }

    public static func parse(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        var token = text
        if let parts = URLComponents(string: text), parts.scheme != nil {
            if parts.scheme == "reppy", parts.host == "invite", parts.path.isEmpty, parts.user == nil,
               parts.password == nil, parts.port == nil { token = parts.queryItems?.first { $0.name == "token" }?.value ?? "" }
            else if parts.scheme?.lowercased() == "https", isWebInvitationPath(parts), let fragment = parts.percentEncodedFragment, fragment.hasPrefix("/invite/") {
                token = String(fragment.dropFirst("/invite/".count))
            } else { return nil }
        }
        guard (40...128).contains(token.count), token.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
        return token
    }

    private static func isWebInvitationPath(_ parts: URLComponents) -> Bool {
        guard parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443 else { return false }
        // Keep previously issued invitations usable when pasted into the app.
        switch parts.host?.lowercased() {
        case webHost, "temarmz-reppy-fd37.twc1.net": return parts.path == webPath
        case "temarmz.github.io": return parts.path == "/REPPY/"
        default: return false
        }
    }
}
