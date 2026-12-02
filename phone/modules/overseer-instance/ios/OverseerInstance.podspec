require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'OverseerInstance'
  s.version        = package['version']
  s.summary        = 'Compile-time guarded Overseer development simulator pin'
  s.description    = package['description'] || s.summary
  s.license        = 'MIT'
  s.author         = 'Overseer'
  s.homepage       = 'https://github.com/beelol/overseer'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => 'https://github.com/beelol/overseer.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
  s.swift_version = '5.9'
end
