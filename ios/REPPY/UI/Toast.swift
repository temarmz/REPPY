import SwiftUI

struct ReppyToast: View {
    @Environment(\.dynamicTypeSize) private var size
    var message: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var body: some View {
        let layout = size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: ReppyMetrics.space8)) : AnyLayout(HStackLayout(spacing: ReppyMetrics.space12))
        layout {
            Label(message, systemImage: "exclamationmark.triangle")
                .font(.subheadline).foregroundStyle(ReppyTheme.error)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionTitle, let action {
                Button(action: action) {
                    Text(actionTitle)
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, ReppyMetrics.space12)
                    .frame(minHeight: ReppyMetrics.small)
                    .background(ReppyTheme.button, in: RoundedRectangle(cornerRadius: ReppyMetrics.radius))
                }.buttonStyle(.plain).layoutPriority(1)
            }
        }
        .padding(ReppyMetrics.space12)
        .background(ReppyTheme.surface, in: RoundedRectangle(cornerRadius: ReppyMetrics.cardRadius))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
    }
}
