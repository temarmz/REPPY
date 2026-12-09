import SwiftUI

struct ReppyToast: View {
    @Environment(\.dynamicTypeSize) private var size
    var message: String
    var onClose: (() -> Void)? = nil
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var body: some View {
        let layout = size.isAccessibilitySize || onClose != nil ? AnyLayout(VStackLayout(alignment: .leading, spacing: ReppyMetrics.space8)) : AnyLayout(HStackLayout(spacing: ReppyMetrics.space12))
        layout {
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.subheadline).foregroundStyle(ReppyTheme.error)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionTitle, let action {
                HStack(spacing: ReppyMetrics.space8) {
                    Button(action: action) {
                        Text(actionTitle)
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, ReppyMetrics.space12)
                            .frame(maxWidth: onClose == nil ? nil : .infinity, minHeight: ReppyMetrics.small)
                            .background(ReppyTheme.button, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
                    }
                    if let onClose {
                        Button(action: onClose) { ReppyToolbarIcon(icon: "xmark") }
                            .accessibilityLabel("Закрыть сообщение")
                    }
                }.buttonStyle(.plain).layoutPriority(1)
            }
        }
        .padding(ReppyMetrics.space12)
        .background(ReppyTheme.surface, in: RoundedRectangle(cornerRadius: ReppyMetrics.cardRadius))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
    }
}
