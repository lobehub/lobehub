import AppKit
import StreamProtocol

/// Where a streamed device's body, screen and buttons go in a view (the Electron viewer draws them in
/// 3D; here they are flat): the body fitted and centred, its screen where the picture shows, the side
/// buttons standing out of its edges. A foldable opened shows its inner display on its side.
public struct DeviceFrameLayout: Equatable {
  public var body: CGRect
  public var screen: CGRect
  public var bodyRadius: CGFloat
  public var screenRadius: CGFloat
  public var buttons: [CGRect]
  public var homeButton: CGRect?

  /// How far a button stands out of the body, in the body's points.
  static let buttonDepth: CGFloat = 3

  /// Whether the picture is the inner display of a foldable: its shape is nearer that screen's.
  public static func unfolded(_ body: DeviceBody, picture: CGSize) -> Bool {
    guard let fold = body.fold, picture.width > 0, picture.height > 0 else { return false }
    let shape = { (w: Double, h: Double) in abs(log(Double(picture.width / picture.height) / (w / h))) }
    return shape(fold.screen.width, fold.screen.height) < shape(body.screen.width, body.screen.height)
  }

  /// Fits the body into `bounds` (AppKit coordinates, y up), leaving room for the buttons.
  public static func fit(_ body: DeviceBody, unfolded: Bool, in bounds: CGRect) -> DeviceFrameLayout {
    let size = unfolded ? CGSize(width: body.fold!.width, height: body.fold!.height) : CGSize(width: body.width, height: body.height)
    let screen = unfolded ? body.fold!.screen : body.screen
    let margin = buttonDepth * 2
    let scale = min(bounds.width / (size.width + margin * 2), bounds.height / (size.height + margin * 2))
    let bodyRect = CGRect(x: bounds.midX - size.width * scale / 2, y: bounds.midY - size.height * scale / 2,
                          width: size.width * scale, height: size.height * scale)
    // Body coordinates run from the top left.
    func rect(x: Double, y: Double, width: Double, height: Double) -> CGRect {
      CGRect(x: bodyRect.minX + x * scale, y: bodyRect.maxY - (y + height) * scale, width: width * scale, height: height * scale)
    }
    let depth = buttonDepth * scale
    var buttons: [CGRect] = []
    var home: CGRect?
    if !unfolded {
      for button in body.buttons {
        switch button.side {
        case .left: buttons.append(CGRect(x: bodyRect.minX - depth, y: bodyRect.maxY - (button.offset + button.length) * scale,
                                          width: depth, height: button.length * scale))
        case .right: buttons.append(CGRect(x: bodyRect.maxX, y: bodyRect.maxY - (button.offset + button.length) * scale,
                                           width: depth, height: button.length * scale))
        case .top: buttons.append(CGRect(x: bodyRect.minX + button.offset * scale, y: bodyRect.maxY, width: button.length * scale, height: depth))
        }
      }
      if let button = body.homeButton {
        home = rect(x: (body.width - button.diameter) / 2, y: button.y - button.diameter / 2, width: button.diameter, height: button.diameter)
      }
    }
    return DeviceFrameLayout(
      body: bodyRect, screen: rect(x: screen.x, y: screen.y, width: screen.width, height: screen.height),
      bodyRadius: body.radius * scale, screenRadius: screen.radius * scale, buttons: buttons, homeButton: home)
  }

  /// The body's outline with its buttons, for the bezel layer.
  var path: CGPath {
    let path = CGMutablePath()
    path.addRoundedRect(in: body, cornerWidth: min(bodyRadius, body.width / 2), cornerHeight: min(bodyRadius, body.height / 2))
    for button in buttons {
      let r = min(button.width, button.height) / 2
      path.addRoundedRect(in: button, cornerWidth: r, cornerHeight: r)
    }
    return path
  }
}
