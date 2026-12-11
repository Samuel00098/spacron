Pod::Spec.new do |s|
  s.name           = 'PinnedSocket'
  s.version        = '0.1.0'
  s.summary        = 'WebSocket pinned to one certificate fingerprint'
  s.homepage       = 'https://github.com/Samuel00098/spacron'
  s.license        = 'MIT'
  s.author         = 'Spacron'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,m,swift}'
end
