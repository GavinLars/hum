import Foundation
import XCTest
@testable import HumKit

final class AudioRouteMatcherTests: XCTestCase {
    private let ts = "2026-12-24T00:00:00.000Z"

    private func makeGavinProfiles() -> [ListeningProfile] {
        [
            ListeningProfile(
                id: "builtin-flat",
                name: "Flat",
                isBuiltIn: true,
                bands: .flat,
                preampDb: 0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-car",
                name: "Car",
                isBuiltIn: true,
                bands: EqBands(hz60: 3.5, hz230: -1.5, hz910: 1.0, hz3600: 2.5, hz14000: 2.0),
                preampDb: -1.5,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-headphones",
                name: "Over-Ear Headphones",
                isBuiltIn: true,
                bands: EqBands(hz60: 2.0, hz230: 0.5, hz910: 0.0, hz3600: 1.5, hz14000: 2.5),
                preampDb: -1.0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-airpods",
                name: "AirPods / Earbuds",
                isBuiltIn: true,
                bands: EqBands(hz60: 1.5, hz230: 0, hz910: 0, hz3600: 0.5, hz14000: 1.5),
                preampDb: -0.5,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-phone-speaker",
                name: "Phone Speaker",
                isBuiltIn: true,
                bands: EqBands(hz60: -3.5, hz230: 2.0, hz910: 1.5, hz3600: 2.5, hz14000: 1.0),
                preampDb: -1.0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "builtin-bluetooth-speaker",
                name: "Bluetooth Speaker",
                isBuiltIn: true,
                bands: EqBands(hz60: 4.0, hz230: 1.5, hz910: 0.5, hz3600: 2.0, hz14000: 3.0),
                preampDb: -2.0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "personal-airpods-pro-3",
                name: "AirPods Pro 3",
                isBuiltIn: false,
                bands: EqBands(hz60: 1.0, hz230: -0.5, hz910: 0.5, hz3600: 1.2, hz14000: 1.8),
                preampDb: -1.5,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "personal-logitech-g-pro-x",
                name: "Logitech G Pro X Headset",
                isBuiltIn: false,
                bands: EqBands(hz60: 1.5, hz230: -2.0, hz910: 0.8, hz3600: 2.2, hz14000: 2.5),
                preampDb: -2.0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "personal-2009-mercedes-slk300",
                name: "2009 Mercedes SLK300",
                isBuiltIn: false,
                bands: EqBands(hz60: 2.5, hz230: -2.2, hz910: 1.5, hz3600: 2.4, hz14000: 1.5),
                preampDb: -2.0,
                createdAt: ts,
                updatedAt: ts
            ),
        ]
    }

    func testAirPodsProBluetoothNameMatchBeatsGenericBluetoothSpeaker() {
        let profiles = makeGavinProfiles()
        let bindings = AudioRouteMatcher.defaultBindings(for: profiles)

        let airPodsProRoute = AudioOutputRoute(
            portType: .bluetoothA2DP,
            portName: "Gavin's AirPods Pro"
        )
        let matched = AudioRouteMatcher.match(
            route: airPodsProRoute,
            bindings: bindings,
            profiles: profiles
        )
        XCTAssertEqual(matched?.id, "personal-airpods-pro-3")

        // Generic Bluetooth speaker falls back to portType (.bluetoothA2DP) -> Bluetooth Speaker.
        let jblRoute = AudioOutputRoute(portType: .bluetoothA2DP, portName: "JBL Charge 5")
        let matchedSpeaker = AudioRouteMatcher.match(
            route: jblRoute,
            bindings: bindings,
            profiles: profiles
        )
        XCTAssertEqual(matchedSpeaker?.id, "builtin-bluetooth-speaker")
    }

    func testCarPlayAndMercedesBluetoothMatchSlk300ForGavinAndCarForMembers() {
        let gavinProfiles = makeGavinProfiles()
        let gavinBindings = AudioRouteMatcher.defaultBindings(for: gavinProfiles)

        let carPlayRoute = AudioOutputRoute(portType: .carAudio, portName: "CarPlay")
        XCTAssertEqual(
            AudioRouteMatcher.match(route: carPlayRoute, bindings: gavinBindings, profiles: gavinProfiles)?.id,
            "personal-2009-mercedes-slk300"
        )

        let mercedesBtRoute = AudioOutputRoute(portType: .bluetoothA2DP, portName: "MB SLK300")
        XCTAssertEqual(
            AudioRouteMatcher.match(route: mercedesBtRoute, bindings: gavinBindings, profiles: gavinProfiles)?.id,
            "personal-2009-mercedes-slk300"
        )

        let logitechRoute = AudioOutputRoute(portType: .usbAudio, portName: "Logitech G Pro X")
        XCTAssertEqual(
            AudioRouteMatcher.match(route: logitechRoute, bindings: gavinBindings, profiles: gavinProfiles)?.id,
            "personal-logitech-g-pro-x"
        )

        // Secondary member account without personal curves resolves profile-namespaced built-in Car.
        let memberProfiles = [
            ListeningProfile(
                id: "member-alex:builtin-flat",
                name: "Flat",
                isBuiltIn: true,
                bands: .flat,
                preampDb: 0,
                createdAt: ts,
                updatedAt: ts
            ),
            ListeningProfile(
                id: "member-alex:builtin-car",
                name: "Car",
                isBuiltIn: true,
                bands: EqBands(hz60: 3.5, hz230: -1.5, hz910: 1.0, hz3600: 2.5, hz14000: 2.0),
                preampDb: -1.5,
                createdAt: ts,
                updatedAt: ts
            ),
        ]
        let memberBindings = AudioRouteMatcher.defaultBindings(for: memberProfiles)
        XCTAssertEqual(
            AudioRouteMatcher.match(route: carPlayRoute, bindings: memberBindings, profiles: memberProfiles)?.id,
            "member-alex:builtin-car"
        )
    }

    func testCustomBindToCurrentOutputTakesTopPriorityOverDefaults() {
        let profiles = makeGavinProfiles()
        let defaults = AudioRouteMatcher.defaultBindings(for: profiles)

        let airPodsRoute = AudioOutputRoute(portType: .bluetoothA2DP, portName: "Gavin's AirPods Pro")
        let customAirPodsBinding = AudioRouteMatcher.makeCustomBinding(
            for: airPodsRoute,
            listeningProfileId: "builtin-flat"
        )
        XCTAssertEqual(customAirPodsBinding.portNamePattern, "Gavin's AirPods Pro")
        XCTAssertTrue(customAirPodsBinding.isCustom)

        let matched = AudioRouteMatcher.match(
            route: airPodsRoute,
            bindings: [customAirPodsBinding] + defaults,
            profiles: profiles
        )
        XCTAssertEqual(matched?.id, "builtin-flat")

        // Custom binding for an aftermarket CarPlay dongle name beats generic CarPlay default.
        let dongleRoute = AudioOutputRoute(portType: .carAudio, portName: "Carlinkit-SLK")
        let customDongleBinding = AudioRouteMatcher.makeCustomBinding(
            for: dongleRoute,
            listeningProfileId: "builtin-headphones"
        )
        XCTAssertEqual(
            AudioRouteMatcher.match(
                route: dongleRoute,
                bindings: [customDongleBinding] + defaults,
                profiles: profiles
            )?.id,
            "builtin-headphones"
        )
    }

    func testBindingsToMissingProfilesAreIgnoredSafely() {
        let profiles = makeGavinProfiles()
        let orphanedBinding = AudioRouteBinding(
            id: "orphan",
            listeningProfileId: "deleted-profile-id",
            portType: .bluetoothA2DP,
            portNamePattern: "airpods pro",
            isCustom: true
        )
        let defaults = AudioRouteMatcher.defaultBindings(for: profiles)
        let route = AudioOutputRoute(portType: .bluetoothA2DP, portName: "Gavin's AirPods Pro")

        let matched = AudioRouteMatcher.match(
            route: route,
            bindings: [orphanedBinding] + defaults,
            profiles: profiles
        )
        XCTAssertEqual(matched?.id, "personal-airpods-pro-3")
    }
}
