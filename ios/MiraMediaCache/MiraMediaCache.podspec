Pod::Spec.new do |s|
  s.name = 'MiraMediaCache'
  s.version = '1.0.0'
  s.summary = 'Local conversation media cache size and cleanup bridge for Mira Mobile.'
  s.homepage = 'https://github.com/uichat-mira/mira-mobile'
  s.license = { :type => 'MIT' }
  s.author = { 'Mira Mobile' => 'mobile@local.invalid' }
  s.source = { :path => '.' }
  s.platform = :ios, '15.1'
  s.source_files = 'MiraMediaCache.mm'
  s.frameworks = 'Foundation'
  s.dependency 'React-Core'
end
