import ActivityKit
import SwiftUI
import WidgetKit

@main
struct SessionActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SessionActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "terminal.fill")
                    .font(.title)
                VStack(alignment: .leading, spacing: 3) {
                    Text("OMP Control").font(.headline)
                    Text(context.isStale ? "Refresh to check progress" : context.state.status)
                        .font(.subheadline)
                }
                Spacer()
                if !context.isStale && context.state.status == "Running" {
                    Text(context.attributes.started, style: .timer)
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .frame(width: 90)
                }
            }.padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label("OMP Control", systemImage: "terminal.fill")
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if !context.isStale && context.state.status == "Running" {
                        Text(context.attributes.started, style: .timer)
                            .monospacedDigit()
                            .multilineTextAlignment(.trailing)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.isStale ? "Refresh to check progress" : context.state.status)
                }
            } compactLeading: {
                Image(systemName: "terminal.fill")
            } compactTrailing: {
                if !context.isStale && context.state.status == "Running" {
                    Text(context.attributes.started, style: .timer)
                        .monospacedDigit()
                        .frame(maxWidth: 60)
                } else {
                    Image(systemName: context.isStale ? "clock" : "bell.fill")
                }
            } minimal: {
                Image(systemName: "terminal.fill")
            }
        }
    }
}
