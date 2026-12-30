// The native PDF renderer displays pixels without exposing the document text to Maestro.
import Foundation
import Vision

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("Usage: swift check-pdf-preview.swift <viewer.png>\n".utf8))
    exit(2)
}
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
request.usesLanguageCorrection = false
let image = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: image).perform([request])
let matches = (request.results ?? []).filter {
    $0.topCandidates(1).first?.string == "Rakazo fixture PDF"
}
print("Exact PDF body matches: \(matches.count)")
exit(matches.count == 1 ? 0 : 1)
