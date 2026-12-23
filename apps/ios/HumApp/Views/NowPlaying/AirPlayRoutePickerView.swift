import AVKit
import SwiftUI
import UIKit

/// Native AirPlay & audio output route picker (`AVRoutePickerView`) styled for Now Playing.
struct AirPlayRoutePickerView: UIViewRepresentable {
    var tintColor: UIColor = UIColor.white.withAlphaComponent(0.88)
    var activeTintColor: UIColor = UIColor.systemIndigo

    func makeUIView(context: Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.prioritizesVideoDevices = false
        picker.tintColor = tintColor
        picker.activeTintColor = activeTintColor
        picker.accessibilityLabel = "AirPlay and Audio Output"
        return picker
    }

    func updateUIView(_ uiView: AVRoutePickerView, context: Context) {
        uiView.tintColor = tintColor
        uiView.activeTintColor = activeTintColor
    }
}
