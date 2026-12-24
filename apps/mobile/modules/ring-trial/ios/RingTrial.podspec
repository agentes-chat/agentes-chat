# A trial of Apple's own call screen (PushKit and CallKit): a local Expo module, linked by `expo prebuild` from
# apps/mobile/modules. Never part of a store build.
Pod::Spec.new do |s|
  s.name           = 'RingTrial'
  s.version        = '1.0.0'
  s.summary        = 'A trial of the system call screen for a ringing call.'
  s.description    = s.summary
  s.license        = 'AGPL-3.0-only'
  s.author         = 'agentes.chat'
  s.homepage       = 'https://agentes.chat'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/agentes-chat/agentes-chat.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'AVFoundation', 'CallKit', 'PushKit', 'Security'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
